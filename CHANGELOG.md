# Changelog

## 0.1.2

- Preview the original source around module-level classes, constants and variables (`sourceHover.showDeclarations`, experimental, default `true`): the whole file up to 30 lines, otherwise 5 lines above to 25 lines below the definition. Local variables, parameters, attributes, class variables, aliased imports, names with several definitions and `.pyi` stubs keep Pylance's hover.
- Omit Pylance's short hover where Source Hover shows source (`sourceHover.showSignature`, experimental, default `false`). Uses the language client Pylance exposes, which is not a documented API; if it is unavailable, Pylance's hover is shown as before.
- Prefer source above other hover content when possible (`sourceHover.showSourceFirst`). Provider order is controlled by VS Code and may temporarily change after a language server restart.
- Add `sourceHover.wrapLongLines`: the default wraps and highlights Python; disabling it enables horizontal scrolling without syntax highlighting. VS Code may convert copied tabs to spaces in highlighted mode.
- Keep optional file path display and the standard VS Code hover; initial size and persistent resizing remain controlled by VS Code.

## 0.1.1

- Hide the source file path and line number by default. Set `sourceHover.showFilePath` to `true` to show them again.

## 0.1.0

- Show Python function and method source in the VS Code hover using the available definition provider.
- Preserve comments and indentation, and split long source into multiple highlighted blocks.
- Reflect changes in open documents and on disk.
