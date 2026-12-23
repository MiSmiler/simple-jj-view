# Simple JJ View

A read-only [Jujutsu](https://jj-vcs.github.io/jj/) change viewer for VS Code. Browse the change graph in the sidebar and review files in VS Code’s built-in diff editor.

<img src="assets/preview.png" alt="Simple JJ View sidebar showing the change graph, bookmarks, and files in an expanded change" width="480">

## Usage

With `jj` on your `PATH`, open a single local Jujutsu workspace in VS Code and select **Graph** in the Activity Bar.

- Expand a change to see its files, then select a file to open its diff.
- Use **Select Revision Range** to switch between the default `jj log` view and other revision ranges.
- Right-click a change to copy its ID or change information.

## Development

Requires Node.js, npm, VS Code 1.90 or later, and `jj`.

```sh
npm ci             # Install dependencies
npm run compile    # Compile the extension
npm test           # Run unit and VS Code integration tests
npm run package    # Build a VSIX package
```

Press `F5` in VS Code to compile the extension and launch the Extension Development Host.
