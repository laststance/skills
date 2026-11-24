const DISPATCH_GRACE_MS = 1_000;
const CONSUMER_TIMEOUT_MS = 25_000;

/**
 * Coordinate one browser wake at a time and verify it against the runtime's real mailbox reader.
 * {@link Session} drives this on its lifecycle timer and after authorized viewer actions.
 *
 * @example
 * const connection = new BrowserConnection({ relay, mailbox, onChange, enabled });
 * connection.request();
 */
export class BrowserConnection {
  constructor({ relay, mailbox, onChange, enabled, now = Date.now, dispatchGraceMs = DISPATCH_GRACE_MS, consumerTimeoutMs = CONSUMER_TIMEOUT_MS }) {
    Object.assign(this, { relay, mailbox, onChange, enabled, now, dispatchGraceMs, consumerTimeoutMs });
    this.relayState = relay ? 'checking' : 'unsupported';
    this.relayVerified = false;
    this.lastConsumer = null;
    this.lastCheckedAt = null;
    this.consumerVersion = 0;
    this.intent = null;
    this.job = null;
    this.closed = false;
  }

  /** Derive the browser's connection indicator from actual mailbox waiters and leases. */
  status() {
    const { listening, working } = this.enabled() ? this.mailbox.activity() : {};
    return {
      consumer: working ? 'working' : listening ? 'listening' : 'idle',
      relay: this.relayState,
      lastConsumerAt: this.lastConsumer === null ? null : new Date(this.lastConsumer).toISOString(),
      lastCheckedAt: this.lastCheckedAt,
    };
  }

  noteConsumer() {
    this.lastConsumer = this.now();
    this.consumerVersion += 1;
    if (this.relayState === 'unconfirmed' && !this.job) {
      this.setRelay(this.relayVerified ? 'available' : 'failed');
    }
    this.onChange();
    this.tick();
  }

  setRelay(state, checked = false) {
    this.relayState = state;
    if (checked) this.lastCheckedAt = new Date(this.now()).toISOString();
    this.onChange();
  }

  /** Verify that the relay is available without starting a turn in the host. */
  async check() {
    if (!this.relay || this.closed || this.job) return;
    this.job = { stage: 'checking' };
    this.setRelay('checking');
    let available = false;
    try {
      available = await this.relay.check();
    } catch {
      // The relay can fail independently of the mailbox and viewer.
    }
    if (this.closed) return;
    this.job = null;
    this.relayVerified = available;
    this.setRelay(available ? 'available' : 'failed', true);
    this.tick();
  }

  /** Coalesce a viewer action with work already scheduled or awaiting a host reader. */
  request({ verify = false } = {}) {
    if (!this.relay || this.closed || !this.enabled() || (this.job && this.job.stage !== 'checking')) return;
    if (!this.intent) this.intent = { verify, after: this.now() + this.dispatchGraceMs };
    else if (verify) this.intent.verify = true;
    this.tick();
  }

  /** Dispatch at most once for a queued batch, leaving failed attempts for explicit retry. */
  tick() {
    if (this.closed || !this.enabled()) return;
    if (this.job?.stage === 'awaiting') {
      if (this.consumerVersion !== this.job.consumerVersion) {
        this.job = null;
        this.setRelay(this.relayVerified ? 'available' : 'failed');
      } else if (this.now() >= this.job.deadline) {
        this.job = null;
        this.setRelay('unconfirmed');
      }
    }
    if (!this.intent || this.job) return;
    const { listening, working, queued } = this.mailbox.activity();
    if (!queued && (!this.intent.verify || listening || working)) {
      this.intent = null;
      return;
    }
    if (listening || working || this.now() < this.intent.after) return;
    this.intent = null;
    void this.wake();
  }

  async wake() {
    this.job = { stage: 'dispatching', consumerVersion: this.consumerVersion };
    this.setRelay('waking');
    let pending = false;
    try {
      await this.relay.wake();
      if (!this.closed) this.relayVerified = true;
      pending = true;
    } catch (error) {
      // A timed-out submission can have reached the host. Wait for proof before offering a retry.
      pending = error?.code === 'wake-unconfirmed';
      if (!pending && !this.closed) this.relayVerified = false;
    }
    if (this.closed) return;
    if (pending && this.consumerVersion === this.job.consumerVersion) {
      this.job.stage = 'awaiting';
      this.job.deadline = this.now() + this.consumerTimeoutMs;
      this.setRelay('waking', true);
      return;
    }
    this.job = null;
    this.setRelay(this.relayVerified ? 'available' : 'failed', true);
  }

  /** Close an ended runtime's relay resources and ignore late transport callbacks. */
  close() {
    if (this.closed) return;
    this.closed = true;
    this.intent = null;
    this.job = null;
    this.relay?.close();
  }
}
