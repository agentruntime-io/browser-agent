# Quoting URLs and text on the command line

The shell reads your line before `browser-agent` does. A URL such as
`https://console.agentruntime.io/billing?tab=plans&x=1` contains characters the shell treats as syntax, so the CLI
can receive a damaged argument, or never run at all. This is the shell's behaviour, not the CLI's.

Characters that cause trouble: `&` `?` `%` `#` `;` `|` `*` `$` quotes and spaces.

## Per shell

| Shell | Quoting that works | Escape character | Traps |
|---|---|---|---|
| **PowerShell** | Single quotes `'...'` are fully literal. A `'` inside is doubled: `'it''s'`. | Backtick, for example `` `& `` | An unquoted `&` is a parse error (it is the call operator). Double quotes expand `$var`. In Windows PowerShell 5.1 a `"` inside an argument passed to a program is mangled, so avoid inner double quotes. |
| **cmd.exe** | Double quotes `"..."`. Single quotes are not quotes. | Caret `^`, for example `^&` | An unquoted `&` splits the line into two commands. `%NAME%` is expanded (write `%%` inside batch files). |
| **bash / Git Bash / zsh** | Single quotes `'...'` are literal. A `'` inside is written `'\''`. Double quotes still expand `$`, backtick and (bash) `!`. | Backslash, for example `\&` | An unquoted `&` sends the command to the background. In zsh an unquoted `?` fails with "no matches found". `#` after a space starts a comment. |

Rule of thumb: put the URL in single quotes in PowerShell, bash and zsh, and in double quotes in cmd.

## Ways that avoid quoting in any shell

1. **Interactive shell.** `browser-agent shell` gives a `browser-agent>` prompt with its own parser. Type
   `open https://example.com/a?x=1&y=2` as plain text. Double or single quotes group words, and a backslash escapes
   a space or quote. Windows paths such as `C:\temp\x.jpg` are left alone.
2. **Clipboard.** `browser-agent open --clip` and `browser-agent nav --clip` read the URL from the clipboard.
3. **Stdin.** `browser-agent open -` and `nav -` read the URL from standard input. Feed it from a literal here-string
   so nothing is interpreted:
   - PowerShell: `@'` newline URL newline `'@ | browser-agent open -`
   - bash: `browser-agent open - <<'EOF'` newline URL newline `EOF`

Do not "fix" a URL by encoding `&` as `%26`: that changes its meaning (the `&` separates query parameters).
