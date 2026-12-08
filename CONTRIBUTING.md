# Contributing

Thank you for your help. Bug reports, tests on other browsers and receivers, and translations are welcome.

## Before you start

- For a security problem, read [SECURITY.md](SECURITY.md). Do not open a public issue.
- For a large change, open an issue first, so we can agree on the design before you write code.
- Problems in `sjuryggd` belong to [sjurygg](https://github.com/wireless-cable/sjurygg-cast).

## Build and test

See [Build](README.md#build) and [DEVELOPING.md](DEVELOPING.md). The repository has no CI. Run these checks before each push and before you open a pull request:

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
npm run build
npx --no web-ext lint --source-dir extension/dist/firefox --warnings-as-errors
cargo fmt --manifest-path host/Cargo.toml --check
cargo clippy --manifest-path host/Cargo.toml --locked --all-targets -- -D warnings
cargo test --manifest-path host/Cargo.toml --locked
```

## Pull requests

- Sign your commits. The `main` branch accepts only signed commits.
- Keep one topic in one pull request. Add a test that fails without your change.
- A change to what the user sees needs the change in all three languages (en, de, zh_TW). If you cannot translate,
  say so in the pull request.
- Write texts in short, simple sentences.
- By opening a pull request, you agree that your contribution is licensed under GPL-3.0-or-later.
