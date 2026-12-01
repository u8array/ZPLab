# Security Policy

## Reporting a vulnerability

Report vulnerabilities privately through **Security → Report a vulnerability** on GitHub. Do not open a public issue.

Include the affected version, steps to reproduce the issue and its security impact.

Please keep the report private while it is being investigated. Reporters are credited in published security advisories unless they request otherwise.

## Supported versions

Only the latest release receives security fixes.

## In scope

- Web app, hosted at app.zplab.org or self-hosted
- Desktop app and updater
- REST server and container images
- MCP server
- ZPL command injection through field or variable values

## Out of scope

- Vulnerabilities in printer firmware
- Vulnerabilities in third-party services outside ZPLab's control
- Deployment misconfigurations
- Intended behavior of user-supplied ZPL, including commands that modify printer settings

## Deployment

The self-hosted server uses bearer token authentication but does not provide TLS. Deploy it outside a trusted network only behind a reverse proxy with TLS termination.
