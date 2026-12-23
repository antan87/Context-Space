# ContextSpace Web Dashboard GUI

The frontend interface for ContextSpace, built with [React](https://react.dev/), [TypeScript](https://www.typescriptlang.org/), [Tailwind CSS](https://tailwindcss.com/), and [Vite](https://vite.dev/).

It provides a dark-themed GUI for multi-repo workspace management, interactive AI agent chat, real-time log streaming, teamwork strategy inspection, and service orchestration.

## 📦 Distribution & Installation

The GUI is not distributed as an independent npm package. Instead, it is packaged and distributed directly through [ContextSpace GitHub Releases](https://github.com/antan87/Context-Space/releases):

1. **Packaged Desktop Application (Recommended):** The GUI is bundled inside the native Electron desktop application distributed via [GitHub Releases](https://github.com/antan87/Context-Space/releases) (`ContextSpaceSetup.exe` for Windows, `ContextSpace-<version>.AppImage` for Linux). End users download and launch the installer or AppImage directly without needing Node.js or npm.
2. **Local Backend Server:** The compiled assets (`dist/`) are bundled into the release and served locally by the ContextSpace server on port 3000 when running `ctxspace dashboard` or `ctxspace ui`.

> [!NOTE]
> End-user installation via `npm install -g @mrpatronz/nexusflow` is deprecated. Users should download pre-built desktop installers or release binaries directly from [GitHub Releases](https://github.com/antan87/Context-Space/releases).

## 🛠️ Development

For frontend development on the GUI:

```bash
# Install dependencies
cd gui
npm install

# Start the Vite development server with HMR
npm run dev
```

When running the Vite dev server separately on `http://localhost:5173`, ensure the backend server is running with `NEXUSFLOW_DASHBOARD_ORIGIN=http://localhost:5173`.

### Building

```bash
# Typecheck and build production assets into dist/
npm run build
```

Production assets are output to `gui/dist/` and served by the ContextSpace backend.

### Testing & Linting

```bash
# Lint the codebase
npm run lint

# Draw single screens in a browser and use them (run this in the repository's root)
npm run test:screens

# Run Playwright end-to-end tests
npm run test:e2e
```

Pick the cheapest test that can show the fault:

| Test | Good for | Time for one |
|---|---|---|
| Unit test, `*.test.ts` | Working something out, without a screen | a few ms |
| Screen test, `*.screen.test.tsx` beside the component | What one screen shows and does: words, clicks, keys, sizes, a request that fails | about 0.2 s |
| Browser test, `e2e/*.spec.ts` | One journey through the whole app: going from page to page, loading again, two parts together | 1.5 s and more |

A screen test draws the component in a real browser, without starting the app. `src/test-support/screen.tsx` answers its
requests as for a workspace in which nothing has happened yet; a test gives the answers it cares about, and fails with a
list when it forgot one. `src/features/board/stepTicking.screen.test.tsx` is a good one to copy. The app moves less in
these tests (`prefers-reduced-motion`), so check a movement itself in a browser test.
