# Changelog

## 0.1.4

- Source Hover remains Python only: Python source files (`.py`) and, new in this version, Python code cells in Jupyter Notebooks (`.ipynb`).
- Jupyter Notebook support (`.ipynb`, notebook type `jupyter-notebook`): Python code cells now show the original source of functions, methods, classes, constants and variables, including the constant summary, defined in the same cell, in another cell of the same notebook, or in an imported `.py` file. Uses the existing definition lookup and reads the defining cell's document directly (unsaved edits included); cells are never merged and the notebook file is not parsed. Constant, variable and class previews are limited to the defining cell.
- If a name has several definitions in a notebook (for example a function redefined in another cell), Source Hover does not guess and leaves Pylance's hover as is. It shows the code as written in the cells, not what the running kernel holds.
- Pylance's short signature is omitted in notebook cells as well, only where Source Hover shows source.
- With `sourceHover.showFilePath`, notebook definitions are labelled `notebook.ipynb, cell N:line`.
- Cells can be added, moved or deleted; cached cell text is dropped when a cell is deleted or its notebook is closed.
- Known limitations: in notebooks, VS Code may handle Ctrl+C in a hover as "copy cell", and its built-in hover copy button may not preserve indentation, so the selected source cannot be copied reliably there. Copying from hovers in `.py` files is unchanged. Python files behave as in 0.1.3.

## 0.1.3

- Add `sourceHover.showConstantSummary` (default `true`): when hovering a module-level `UPPER_CASE` constant, show its declaration and inline comment as a short syntax-highlighted block above the unchanged source preview, in both wrapped and unwrapped modes. Long comments wrap; the summary and the source are copied separately. Only alignment spaces are omitted in the summary; `#` inside strings is not treated as a comment. Multi-line declarations and comments on separate lines get no summary. Uses the existing definition lookup without extra queries or indexing.
- Functions, methods, classes and other variables are unchanged.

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
