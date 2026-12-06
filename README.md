# Source Hover

See the full source of a Python function or method by hovering over its name in VS Code. Source Hover uses the installed Python definition provider to find the definition and shows its source in the standard editor hover, including comments, decorators and indentation.

## Getting started

1. Install a Python language extension that provides Go to Definition, such as Pylance, and open a Python project.
2. Hover over a function or method call whose definition can be resolved to a Python source file.
3. Scroll the hover to read long functions. Drag the hover border to resize it where supported by your VS Code version. VS Code manages the hover size; it may reset after reloading the window.

Source Hover supports local file documents. Results depend on the definition provider and available source. Very long functions are split into multiple highlighted code blocks.

## Setting

- `sourceHover.enabled` (default: `true`): Enable or disable source hovers.
- `sourceHover.showFilePath` (default: `false`): Show the definition's file path and line number above the source. Changes apply to the next hover without restarting VS Code.

Pylance and other extensions can contribute their own hover content, such as a function signature. This setting only controls the path added by Source Hover.

## Privacy

Source Hover reads definitions through VS Code and reads the relevant source using VS Code's workspace APIs. The extension itself does not send source code over the network or include telemetry. Other extensions and VS Code have their own behavior and settings.

## Development

Run `npm install`, then `npm run compile`. Use `npm run test:stable` or `npm run test:insiders` to run integration tests against installed VS Code and Pylance. On Windows the test runner finds `code.cmd` or `code-insiders.cmd` on PATH; alternatively set `SOURCE_HOVER_VSCODE_STABLE` or `SOURCE_HOVER_VSCODE_INSIDERS` to the corresponding executable path. Tests use a separate user-data directory and the edition's installed extensions. `npm run package` builds a VSIX for review.

The Korean documentation is available in `README.ko.md` in the source repository.

## License

The source code and documentation are licensed under the MIT License. Copyright (c) 2026 BJHM Labs. See [LICENSE](LICENSE). The brand images and product icon are excluded; see [BRAND.md](BRAND.md).
