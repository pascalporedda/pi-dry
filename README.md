# pi-dry

Stop a Pi agent from writing the same function again and again.

pi-dry runs [jscpd](https://github.com/kucherenko/jscpd) on your project while the agent works. When the agent adds code that duplicates existing code, pi-dry tells the agent where the existing copy is, so it can reuse it.

```
pi-dry: 1 duplicate in code added during this run:
- src/feature/guard.js:1-3 duplicates src/utils/isRecord.js:1-3 `export function isRecord (value) {` (same structure)
Reuse the existing code and remove the copy. Keep a duplicate only on purpose, and say why.
```

jscpd compares the syntax trees of functions. It finds copies with other names, other variable names and other literals, not only copy-paste.

## Install

```sh
pi install git:github.com/pascalporedda/pi-dry
```

Run `/reload` in existing Pi sessions. The jscpd binary comes with the package. You do not need to install it separately.

## Usage

pi-dry defaults to settle mode for every project. Use `/dry off` to disable it for a project, including future sessions.

```
/dry on       # check once the agent is done (same as /dry settle)
/dry settle   # check once the agent is done
/dry edit     # check after every edit and write
/dry off      # stop checking this project
/dry          # show the status
```

pi-dry remembers the mode, including off, for each project (the git root, or the working directory outside git) in `~/.pi/agent/pi-dry.json`. The footer shows `dry: settle` or `dry: edit` while a check is active.

### Settle mode

When the agent is done, pi-dry scans the project once. If the run added duplicates, pi-dry adds a message with the findings and lets the agent continue for one more turn to fix them. pi-dry does this at most once for each prompt.

Use settle mode by default. While the agent moves code, it often writes the new copy before it deletes the old one. Settle mode only sees the result.

### Edit mode

After each successful `edit` or `write`, pi-dry scans the project and appends the findings for that file to the tool result. The agent sees them immediately. Edit mode can report a copy that the agent is about to delete.

## What counts as a duplicate

pi-dry reports a clone from jscpd only when at least one side of it is code the agent added in the current prompt:

- The file was changed with `edit` or `write` in this prompt.
- That side is an additional occurrence of the code compared with the file before the first change.

Duplicates that were in the project before are not reported. pi-dry reports each finding once for each prompt. Only programming languages count. Clones in Markdown, JSON, CSS and other markup or data files are ignored. In Vue, Svelte and Astro files, jscpd compares the code in the script blocks.

## Configuration

jscpd reads `.jscpd.json` in the project root, for example to ignore folders:

```json
{
	"ignore": ["**/fixtures/**", "**/migrations/**"],
	"similarity": 0.85
}
```

jscpd also skips the files in `.gitignore`. pi-dry always turns on function similarity (`--similarity`, with the threshold from `.jscpd.json` or 0.8) and sets `--min-lines 1` and its own report output. These options override `.jscpd.json`. All other options come from `.jscpd.json`. See the [jscpd options](https://github.com/kucherenko/jscpd/blob/master/docs/rust.md#options).

## Limitations

- pi-dry tracks changes made with the `edit` and `write` tools only. Code that the agent adds with `bash`, for example with `sed`, is not reported.
- Each check scans the full project. On a project with 2,000 source files, a scan takes about 0.2 seconds. A scan stops after 30 seconds.
- jscpd compares functions by structure. A function declaration and an arrow function with the same body have different structures, so jscpd does not always pair them.
- If a check fails, pi-dry shows one warning and lets the agent continue.

## Development

Use [Vite+](https://viteplus.dev/). The Node 26 version is pinned in `.node-version`.

```sh
vp install
vp check
vp test run
```

To try a local copy in Pi:

```sh
pi -e ./src/index.ts
```

## License

MIT
