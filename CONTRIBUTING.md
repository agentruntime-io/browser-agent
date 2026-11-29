# Contributing

Thanks for looking. Issues and pull requests are welcome.

- **Security problems:** do not use a public issue; see [SECURITY.md](SECURITY.md).
- **Scope:** browser-agent drives the user's real browser for agents the user runs. It does not hide that it is automation: pull
  requests that add stealth, fingerprint or user-agent changes, captcha solving, or ways around a site's bot checks will not be accepted
  (see [docs/VISION.md](docs/VISION.md) and [docs/SAFETY.md](docs/SAFETY.md)).
- **Privacy:** if you add a permission, a network call, or new stored data, update the privacy policy text it rests on
  ([docs/PRIVACY_POLICY.md](docs/PRIVACY_POLICY.md) says how).

## Build and test

```bash
cd server && npm install && npm run build && npm test
```

The end-to-end suite (`npm run test:e2e`) opens a real Chromium window with the unpacked extension; see the README.

Licence: contributions are accepted under Apache-2.0 (see [LICENSE](LICENSE)).
