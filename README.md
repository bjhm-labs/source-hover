# Source Hover

See the original Python source behind a name by hovering over it in VS Code. Functions and methods are shown in full; module-level classes, constants and variables are shown with the surrounding source of their definition, and `UPPER_CASE` constants get a short summary of their declaration and inline comment above it. Source Hover uses the installed Python definition provider (Go to Definition) to find the definition and shows the source exactly as written in the standard editor hover, including comments, decorators and indentation.

Currently supports Python only, including Python source files (.py) and Python code cells in Jupyter Notebooks (.ipynb).

## Getting started

1. Install a Python language extension that provides Go to Definition, such as Pylance, and open a Python project.
2. Hover over a function or method call, or a module-level class, constant or variable, whose definition can be resolved to a Python source file.
3. Scroll the hover to read long functions. Drag the hover border to resize it where supported by your VS Code version. VS Code manages the hover size; it may reset after reloading the window.

Source Hover supports local Python files and Python code cells in Jupyter Notebooks. Results depend on the definition provider and available source. Very long functions are split into multiple highlighted code blocks.

## Jupyter Notebooks

In a Jupyter Notebook (`.ipynb`), hover over a name in a Python code cell to see the source of a function, method, class, constant or variable defined in the same cell, in another cell of the same notebook, or in an imported `.py` file. Constant, variable and class previews show the source of the defining cell only; cells are never merged. Unsaved cell edits are shown, and cells can be added, moved or deleted. Markdown cells and cells in other languages are not affected. With `sourceHover.showFilePath`, a notebook definition is labelled `notebook.ipynb, cell N:line`.

Notebook limitations:

- In a notebook, pressing Ctrl+C in a hover may be handled by VS Code as "copy cell", so the whole cell is copied instead of the text selected in the hover. VS Code's built-in hover copy button may not preserve the original indentation in notebooks either. Copying from hovers in `.py` files works as before.
- If a name is defined more than once (for example redefined in another cell) and the definition is ambiguous, Source Hover shows nothing and Pylance's hover is used.
- Source Hover shows the code as written in the cells. It does not track the kernel's state or the order in which cells were run.
- VS Code's usual hover size and rendering limits still apply.

## Settings

- `sourceHover.enabled` (default: `true`): Enable or disable source hovers.
- `sourceHover.showDeclarations` (default: `true`, experimental): Besides functions and methods, preview the original source around module-level constants, variables and classes, using the location returned by Go to Definition. Files of 30 lines or fewer are shown whole; longer files from 5 lines above to 25 lines below the definition, never cutting a multi-line definition. Lines are shown exactly as written; the hover cannot be scrolled to the definition automatically. Local variables, parameters, loop variables, attributes, class variables, aliased imports, names with several definitions and `.pyi` stubs keep the usual Pylance hover. Set to `false` to show functions and methods only.
- `sourceHover.showConstantSummary` (default: `true`): In settings modules where many constants sit together with comments aligned far to the right, it can be hard to connect a constant with its comment. For module-level constants this shows the declaration and its inline comment as a short, syntax-highlighted block above the source preview, for example `SEARCH_TOP_K = 10` with its comment on the next line. Long comments wrap. Only alignment spaces are omitted in that block; the source below is unchanged, and the two blocks are copied separately. Not shown when `sourceHover.showDeclarations` is `false`. Limitations: constants are recognized only by the Python `UPPER_CASE` naming convention; multi-line declarations get no summary; only an inline comment on the same line is used, not comments above the declaration or on separate lines; classes, functions and other variables get no summary.
- `sourceHover.showFilePath` (default: `false`): Show the definition's file path and line number above the source. Changes apply to the next hover without restarting VS Code.
- `sourceHover.showSourceFirst` (default: `true`): Prefer the source above other hover content. VS Code does not guarantee provider ordering; immediately after Pylance restarts the signature may appear first until ordering recovers. Reload the window to fully apply turning this off.
- `sourceHover.showSignature` (default: `false`, experimental): When Source Hover shows source (a function, or a constant, variable or class preview), Pylance's short hover (for example `(function) def name(...)` or `(constant) NAME: int`) is omitted. Wherever Source Hover shows no source (unsupported names, modules, the definition itself), Pylance's hover is unchanged. Set to `true` to show both. This uses the language client that Pylance exposes through its extension API; if a Pylance version does not expose it, the signature is simply shown as before. Right after Pylance restarts, the first hover may still include the signature.
- `sourceHover.wrapLongLines` (default: `true`): Wrap long lines and show Python syntax highlighting. Set to `false` for unwrapped plain text and horizontal scrolling; move the pointer into the hover and use its horizontal scrollbar.

In unwrapped mode HTML special characters are escaped for display, while copied source preserves the original characters, including tabs. In highlighted mode VS Code may convert copied tabs to four spaces. Very long source may be split into blocks.

In highlighted mode VS Code renders the code block itself, so an individual line inside the preview cannot be given its own background highlight; the constant summary is the alternative.

VS Code controls hover dimensions and resizing. Highlighted mode may have a width limit; height is limited by the content and available space. The extension cannot set the initial size ratio or permanently remember a resized hover across restarts.

The Pylance integration behind `sourceHover.showSignature` relies on the language client that Pylance currently exposes, which is not a documented public API. A future Pylance release may change it; Source Hover then simply shows Pylance's hover as well, and other Pylance features (completion, Go to Definition, diagnostics) are never affected.

Other extensions can still contribute their own hover content. `sourceHover.showFilePath` only controls the path added by Source Hover, and `sourceHover.showSignature` only affects Pylance's hover.

## Privacy

Source Hover reads definitions through VS Code and reads the relevant source using VS Code's workspace APIs. The extension itself does not send source code over the network or include telemetry. Other extensions and VS Code have their own behavior and settings.

## Development

Run `npm install`, then `npm run compile`. Use `npm run test:stable` or `npm run test:insiders` to run integration tests against installed VS Code and Pylance. On Windows the test runner finds `code.cmd` or `code-insiders.cmd` on PATH; alternatively set `SOURCE_HOVER_VSCODE_STABLE` or `SOURCE_HOVER_VSCODE_INSIDERS` to the corresponding executable path. Tests use a separate user-data directory and the edition's installed extensions. `npm run test:signature:stable` and `npm run test:declarations:stable` (or `:insiders`) cover Pylance signature hiding and declaration previews. `npm run test:notebook:stable` covers Jupyter Notebooks (requires the Jupyter extension; cells are never run). `npm run package` builds a VSIX for review.

The Korean documentation is available in `README.ko.md` in the source repository.

## License

The source code and documentation are licensed under the MIT License. Copyright (c) 2026 BJHM Labs. See [LICENSE](LICENSE). The brand images and product icon are excluded; see [BRAND.md](BRAND.md).
