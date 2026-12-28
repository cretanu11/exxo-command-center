# EXXO Command Center

EXXO Command Center is a Romanian-language web application for teams building water and sewer networks. It connects design drawings, field measurements and progress reports so engineers can trace a reported quantity back to the pipe section or manhole it represents.

## From design to handover

| Stage | What the team can do |
| --- | --- |
| Planning | Import DXF plans, work with Romanian Stereo 70 coordinates and link network elements to bill-of-quantities items. |
| Fieldwork | Record GPS positions, cover and invert elevations, installation status and site photos. Queue survey points and trench updates when connectivity drops. |
| Engineering review | Compare measured elevations with the design, investigate slope warnings and check for potential utility conflicts. |
| Reporting | Track installed pipe length, completed manholes and inspection records. Load a contract estimate to follow financial progress. |
| Client access | Share a project-specific link with a network plan, progress figures, open issues and supporting photos. The office can rotate the link. |

For example, when a crew reaches a manhole, it can record the measured cover elevation (**CT**) and invert elevation (**CR**) against that asset. An engineer can then review deviations from the design. The client portal draws on the same project records, so the office can share progress without retyping a separate report.

## Run locally

Use Node.js 24 and npm. The API uses the built-in `node:sqlite` module. The following commands use a POSIX shell and generate a temporary local secret.

```sh
git clone https://github.com/cretanu11/exxo-command-center.git
cd exxo-command-center
npm ci
export EXXO_SSO_SECRET="$(node -p "require('node:crypto').randomBytes(32).toString('hex')")"
npm run dev
```

Open the URL printed by Vite, usually [http://127.0.0.1:5173](http://127.0.0.1:5173). The development script starts both Vite and the Express API. Vite proxies API requests to port 8787.

Starting the services does not grant access to an existing project. For Devistiq single sign-on, configure the same secret on both services and set the appropriate account and service URLs.

### Configuration

Pass settings through the server environment. See [.env.example](.env.example) for integration settings. Keep real credentials out of Git.

| Variable | Purpose |
| --- | --- |
| `EXXO_SSO_SECRET` | Required at startup. Use a persistent secret for a shared deployment. |
| `DATA_DIR` | Local application data directory. Defaults to `work/data`. |
| `PUBLIC_URL` | Public base URL used for shared links. |
| `DEVISTIQ_URL`, `ADMIN_EMAIL` | Sign-in service and administrator account. |
| `GROQ_API_KEY`, `GROQ_TEXT_MODEL` | Groq integration. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Browser push notifications. |

## Development checks

| Command | Scope |
| --- | --- |
| `npm test` | Geometry, coordinate systems, DXF parsing and voice input tests. |
| `npm run smoke` | Starts a separate server with temporary data to exercise survey imports, document exports, field login and backups. |
| `npm run build` | Builds the web client into `dist/`. |

## Code guide

- [React application](src/main.jsx) · [Network map](src/Topo.jsx) · [Field interface](src/Field.jsx) · [Offline queue](src/offlineQueue.js)
- [Express API](server.mjs) · [Network calculations](network.mjs) · [Coordinate systems](crs.mjs)
- [Site operations](ops.mjs) · [Client and asset pages](publicPages.mjs)

## Reporting issues

Include the steps to reproduce the issue, expected results and actual results. For a mapping issue, include the coordinate system and a small synthetic example. Remove client details, private links, site coordinates and credentials before posting.
