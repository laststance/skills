---
name: zoxide-style-help
description: |
  Gives a CLI the --help screen of zoxide (version, author, URL, one-line description, then bold underlined titles over aligned lists) and a --version flag that prints the same first line.
  Use when: the user wants a CLI's --help to look like zoxide's, wants a plain --help made easy to scan, or a CLI cannot print its version.
  Keywords: zoxide help, --help format, --version, usage screen, CLI help layout, zoxide 形式, ヘルプ画面.
argument-hint: "[path to the CLI project]"
---

# zoxide-style help

Give a CLI the `--help` layout of [zoxide](https://github.com/ajeetdsouza/zoxide), and a `--version` flag that prints the same first line.

<essential_principles>

- **Bold and underline only, no color codes.** zoxide sets no color. A screenshot with green titles shows the terminal profile's color for bold text.
- **Only the sections this CLI has.** No commands, arguments or environment variables means no such title.
- **Lose nothing.** Every fact on the old help screen is on the new one, or in the README with the user told.
- **Ask before printing an email address.** zoxide shows its author's. Without an answer, print only the name or organization the project already publishes.

</essential_principles>

## The format

```
mytool 1.4.0
Example Org
https://github.com/example/mytool

One line that says what the tool does

Usage:
  mytool [OPTIONS] <COMMAND>

Commands:
  add     Add an entry
  remove  Remove an entry

Options:
  -o, --output <FILE>  Write the result to FILE
      --dry-run        Show the changes without making them
  -h, --help           Print help
  -V, --version        Print version

Environment variables:
  MYTOOL_HOME  Path for data files
```

| Part | Style |
|---|---|
| First line and titles, colon included | bold + underline: `\x1b[1;4mUsage:\x1b[0m` |
| Names: the command in `Usage:`, commands, flags, keys, variables | bold: `\x1b[1m--help\x1b[0m` |
| The `, ` between two names, `<VALUE>`, descriptions, author, URL | plain |

- **Order:** `Usage:`, `Commands:`, `Arguments:`, `Options:`, `Environment variables:`. A list only this tool has, such as its keys, goes right after `Usage:` under its own title, and a short plain note may follow that title: `Controls: press Ctrl+G, then one key`.
- **Rows:** indent by two spaces. In each section, descriptions start two spaces after the longest name; pad by the length of the plain text, not of the text with escape codes. An option without a short form starts four spaces further right, so every `--` lines up. `-h` and `-V` come last.
- **Usage line:** `[OPTIONS]` only when there is an option besides `-h` and `-V`; `<COMMAND>` only when there are commands.
- **Descriptions:** a capital first letter and no period. Commands and options start with a verb, arguments and variables with a noun.
- **Subcommands:** the same layout. `mytool add --help` starts with `mytool-add 1.4.0`, its usage line starts with `mytool add`, `mytool add -V` works too, and `Environment variables:` appears on every screen.
- **Width:** 80 columns, or the width of the pane when people read the help in a split.

## Steps

1. **Look first.** Run the CLI with `--help`, `-h`, `--version`, `-V` and an unknown option, and each subcommand with `--help`. Keep the output and exit codes. Find the argument parser, the place that holds the version, author and URL, and the tests and docs that quote the help.
2. **Version.** Read it from what the package or build already records, never from a second constant: `debug.ReadBuildInfo()` in Go (`Main.Version` without its `v`), `CARGO_PKG_VERSION` in Rust, `package.json` in Node, `importlib.metadata` in Python (by package name, which can differ from the command name). When it cannot be read, as in an uninstalled checkout, print `(devel)`; `--help` must still work. `--version` prints plain text, without the bold and underline. Use `-V` as the short form unless the user names another one, and leave a `-v` that already means verbose alone.
3. **Help.** With a parser, change its help template or formatter, so new options still appear by themselves, and turn off colors the parser adds on its own, as `argparse` does in Python 3.15. For `clap`, copy `HelpTemplate` from zoxide's [`src/cmd/cmd.rs`](https://github.com/ajeetdsouza/zoxide/blob/main/src/cmd/cmd.rs). Without a parser, keep the rows in one table and let the code work out the column width.
4. **Plain text outside a terminal.** Leave out the escape codes when stdout is not a terminal, `TERM` is `dumb`, or `NO_COLOR` is set and not empty. Errors keep their format and exit code.
5. **Tests and docs.** Test the full plain text of the screen, the styles in a PTY, and the pipe. Update the README, and the changelog if the project has one.

## Check the real output

```bash
# </dev/null keeps `script` working in an agent shell that has no terminal
script -q /dev/null mytool --help </dev/null | cat -v                  # macOS: ^[[1;4m on titles, ^[[1m on names, no ^[[3x color
script -qec "mytool --help" /dev/null </dev/null | cat -v              # the same on Linux
script -q /dev/null env TERM=dumb mytool --help </dev/null | cat -v    # no ^[ at all; the same with NO_COLOR=1
mytool --help | cat -v                                                 # no ^[ at all
mytool --help | awk '{ if (length($0) > m) m = length($0) } END { print m }'    # widest line
```

With zoxide installed, compare `zoxide --help` and `zoxide query --help` with the new screens.

<success_criteria>

- [ ] `--version` and its short form print the same text that starts `--help`
- [ ] The commands above show the right styles in a terminal and no escape codes elsewhere
- [ ] Every fact from the old help is still there, or the user knows where it went
- [ ] An unknown option still fails with its old exit code
- [ ] Tests pass and the docs match

</success_criteria>
