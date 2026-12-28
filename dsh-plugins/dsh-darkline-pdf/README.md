# dsh-darkline-pdf (Beta)

Standalone open-source [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) plugin powered by [Darkline](https://github.com/anomalyco/darkline) (Rust, `MIT OR Apache-2.0`), with deep native adaptation for **LobsterAI**.

## Features

- **6 Native DSH Agent Tools** (`pdf_inspect`, `pdf_read`, `pdf_search`, `pdf_export`, `pdf_edit`, `pdf_show`)
- **Academic Paper Workflows**: Auto-generated heading outlines when bookmarks are missing, multi-column Markdown/Word/Excel export, normalized bounding-box search with clickable `#pdf-ref?...` citations, and live `pdf_show` viewer jump + highlight pointers
- **100% Local Privacy & Offline OCR**: Native macOS Apple Vision, Windows OCR, and PP-OCRv6 support; automatic `.before-edit.pdf` backups before in-place edits
- **Dual UI Surface**:
  - **In LobsterAI**: Deeply integrated into the right-hand Artifact Panel PDF Reader (split view, selectable text layer, floating Translate/Explain Formula/Add-to-Chat bar, clickable citation jump)
  - **In Vanilla DSH**: Built-in `darkline-pdf-workbench` panel accessible from the DSH sidebar

## Installation (LobsterAI & Vanilla DSH)

Install directly from GitHub in **Settings → Plugins → Install Plugin** (or via CLI):

```bash
# From the LobsterAI repository subdirectory (replace `main` with a branch, tag, or commit SHA)
dsh plugin add "github:netease-youdao/LobsterAI#main&path:/dsh-plugins/dsh-darkline-pdf"

# Or from a local checkout
dsh plugin add ./dsh-plugins/dsh-darkline-pdf
```

## Mirror Configuration (China / Private CDN)

Set any of these environment variables before installing or resolving the Darkline CLI binary (`LOBSTERAI_DARKLINE_*` aliases are also accepted for backwards compatibility). Downloads try configured mirrors first and automatically fall back to GitHub Releases, with mandatory SHA-256 verification on every source:

- `DARKLINE_CLI_URL`: exact URL to the current platform's binary/archive
- `DARKLINE_MIRROR_URLS_JSON`: JSON map of per-target exact URLs (ideal for object storage like NOS where filenames have random prefixes), e.g. `{"mac-arm64":"https://.../darkline-darwin-arm64.tar.gz","win-x64":"https://.../darkline-windows-x64.exe"}`
- `DARKLINE_BASE_URL`: base mirror directory hosting `darkline-1.7.7-*` assets by filename
- `DARKLINE_SEARCH_DIRS`: `PATH`-delimited directories searched for a bundled `darkline` binary
- `DARKLINE_BIN`: explicit path to a preinstalled `darkline` binary
