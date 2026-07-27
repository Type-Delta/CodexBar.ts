
# CodexBar Port

A cross-platform port of the **CodexBar CLI** from Swift to TypeScript. It ships as a plain
Node package — installed and run with npm/node — and is bundled at build time with
[Bun](https://bun.sh). It mirrors the original CLI's command/flag surface, its text and
JSON output shapes, and the core usage / pace / cost logic. macOS-only mechanisms are replaced by
cross-platform equivalents: secrets live in the OS keychain (via
[keytar](https://www.npmjs.com/package/keytar) — Windows Credential Manager, macOS Keychain, Linux
libsecret) and WebKit browser scraping becomes a clean file-based stub, so it runs on Windows,
Linux, and macOS.

## Scope

- Core functionalities
- CLI Interface
- API for integration with other tools
- Claude Code provider integration
- Codex provider integration
