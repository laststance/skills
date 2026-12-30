---
name: ts-pattern-refactor
description: Refactor branches to ts-pattern
---

# ts-pattern Refactor

Convert every branch whose cases `.exhaustive()` can prove complete to `match().with().exhaustive()`.

## The Rule

**If `.exhaustive()` can prove that no other case exists, convert. Size and form do not matter.** A two-line `if`, a two-case `switch`, a single ternary and a lone `{status === 'x' && <Block />}` all count, in JSX and in plain TS.

This rule beats any branch-count threshold in other rule files or project memory (for example "ts-pattern for 4+ cases").

Look at the type of the **value under test**, not at the result of the comparison. `status === 'a'` tests `status`. `count > 0` tests `count`.

### Convert: the type is closed

| Type of the value | Arms that prove it |
|---|---|
| `boolean` | `true`, `false` |
| Literal union, string enum | every member |
| Discriminated union | `{ kind: 'x' }` for every variant |
| `T \| null \| undefined` | `P.nullish`, `P.nonNullable` |
| `string \| number`, `Error \| string` | `P.string`, `P.number`, `P.instanceOf(Error)` |
| `T[]`, empty or not (`items.length === 0`) | `[]`, `[P._, ...P.array()]` |
| Several closed values at once | `match([a, b])` with tuple patterns |
| Numeric enum | Each member with its own number: `Num.Red satisfies 0 as 0`, `Num.Blue satisfies 1 as 1`. Plain `Num.Red` never proves it ([issue #183](https://github.com/gvergnaud/ts-pattern/issues/183)) |

### Leave: the type is open

- `number` or `string` tested for certain values: `count > 0`, `code === 404`, `switch (name) { … default: }`. Even `P.number.gt(0)` plus `P.number.lte(0)` fails with `NonExhaustiveError<number>`. A truthiness test on a nullable value is different: convert `if (name)` with `string | undefined`.
- `any`, `unknown`, and generics such as `T | null` with `T` unresolved. For `T extends 'a' | 'b'`, `match<'a' | 'b'>(x)` works.
- A compound condition with one open operand: `user && count > 0`.

**Do not fake the proof.** These compile but prove nothing:

- `.otherwise()`, or `P._` in place of the members you did not list. A new member would fall into it in silence. A wildcard may stand for a whole type, never for leftover members: `P.string` for the `string` in `string | undefined`, or `P._` for all of the second value in `[false, P._]`.
- `match(count > 0)`. It proves `true` and `false`, not the cases of `count`.

### Leave: the code cannot move into a handler

`break`, `continue`, `yield`, or a `return` out of an enclosing loop cannot cross a handler function. Leave these and list them in the report.

`Record<Status, X>` lookups are already checked by the compiler. They are not branches.

## Workflow

### 1. Set up

- `strict: true` must be on in `tsconfig.json`. Without it, `match(x: 'a' | null).with('a', …).exhaustive()` compiles and `null` throws at runtime.
- Install or update `ts-pattern@latest` with the project's package manager. Use 5.9.1 or newer: it cuts type instantiations by 70-80% on big literal unions, which matters when every branch becomes a `match`.
- Check the current API in Context7 (`/gvergnaud/ts-pattern`) before you use a pattern this file does not show.

### 2. Find

Run from the repo root. `rg` skips ignored files, and `-t ts` covers `.tsx` (`-t tsx` does not exist).

```bash
rg -n -t ts '\b(if|switch)\s*\('           # if, else if, switch
rg -n -t ts '(^|\s)\?\s'                   # ternaries
rg -n -t ts '&&\s*(\(?\s*<|\(?$)'          # JSX && fragments
```

Every hit is a candidate. Read the type of the value under test (Serena, LSP hover, or the declaration) and apply The Rule. In a big repo, finish one folder at a time.

### 3. Convert

**Two-line `if`**

```tsx
// Before
if (theme === 'dark') return '#000'
return '#fff'

// After: theme is 'dark' | 'light'
return match(theme)
  .with('dark', () => '#000')
  .with('light', () => '#fff')
  .exhaustive()
```

**Early return on a nullable value.** The rest of the function becomes the other arm. An arm may also `throw`.

```tsx
// Before
if (!user) return <SignIn />
return <Profile name={user.name} />

// After: user is User | null
return match(user)
  .with(null, () => <SignIn />)
  .with(P.nonNullable, ({ name }) => <Profile name={name} />)
  .exhaustive()
```

**Lone `&&` or `if` without `else`.** Name the members that do nothing.

```tsx
// Before
{status === 'error' && <Alert />}

// After: status is 'error' | 'loading' | 'ready'
{match(status)
  .with('error', () => <Alert />)
  .with('loading', 'ready', () => null)
  .exhaustive()}
```

**Assignment.** Assign the result. A `let` set inside handlers fails with TS2454.

```tsx
// Before
let label: string
switch (result.kind) {
  case 'ok': label = result.data; break
  case 'error': label = result.message; break
}

// After: result is a discriminated union
const label = match(result)
  .with({ kind: 'ok' }, ({ data }) => data)
  .with({ kind: 'error' }, ({ message }) => message)
  .exhaustive()
```

**Compound condition**

```tsx
// Before
if (isAdmin && isOnline) return 'full'
return 'limited'

// After: both are boolean
return match([isAdmin, isOnline])
  .with([true, true], () => 'full')
  .with([true, false], [false, P._], () => 'limited')
  .exhaustive()
```

Keep the behavior the same:

- **Truthiness**: `if (name)` also rejects `''`. Put falsy values in the falsy arm first: `.with(P.nullish, '', …)` for strings, `.with(P.nullish, 0, NaN, …)` for numbers. The compiler does not catch this.
- **Short circuit**: `a() && b()` skips `b()`, but `match([a(), b()])` runs both. For `user && user.active`, match one object: `{ active: true }` against `{ active: false }, P.nullish`.
- **Values from outside** (API, storage, `JSON.parse` with a cast): the old `else` accepted a value the type does not list, but `.exhaustive()` throws `NonExhaustiveError`. Keep the old result with `.exhaustive((unexpected) => oldDefault)`.
- **`await`** in an arm: make that handler `async` and `await` the whole `match`.

Delete `assertNever` and `const _: never = x` checks that `.exhaustive()` replaces. Add a one-line comment above each `match()` that names the closed type.

### 4. Prove

Run the project's typecheck, lint and tests at the same time. The typecheck is the judge:

| Error | Meaning |
|---|---|
| `Type 'NonExhaustiveError<X>' has no call signatures` | `X` has no arm. Add it. If `X` is `number`, `string` or `unknown`, the type is open: restore the old code |
| TS2769 `No overload matches this call` on `.with` | The pattern can never match the type, or the handler is not a function |

The typecheck misses two things, so check them by eye:

- **A `match` with no `.exhaustive()`** compiles, and its handlers still run.
- **Two classes with the same shape**: `P.instanceOf(A)` alone also "proves" `B`.

If a test fails, fix or restore that one file, then rerun the failed check.

### 5. Report

List the files converted, and the branches left with the reason for each kind (open type, or code that cannot move into a handler). Keep unrelated cleanups out of the diff.

## API by Version

Latest is 5.9.2 (2026-10-14), checked on 2026-12-30 with TypeScript 7.1.2. See the [releases](https://github.com/gvergnaud/ts-pattern/releases) for newer ones.

| Version | Change |
|---|---|
| 5.7.0 | `.exhaustive(handler)` takes a fallback for values outside the type |
| 5.7.1 | An optional discriminant (`{ type?: 'one' }`) needs `{ type: P.optional(undefined) }`. `{ type: undefined }` no longer proves it |
| 5.8.0 | `.narrow()` removes handled cases from nested unions, so later handlers get the exact type. `.exhaustive()` does not need it |
| 5.9.0 | `P.record(key, value)` matches when all entries match. The package is tree-shakable |
| 5.9.1 | Faster type checking. An invalid `.with()` now reports TS2769 |
| 5.9.2 | Type errors name `Pattern<…>` instead of internal types |
