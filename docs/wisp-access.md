# Restricting local Wisp access

This opt-in mode protects ShadowV3's built-in WebSocket Wisp and WebTransport relay on the same HTTPS origin. It does not secure a separate upstream or a directly exposed listener. A page pass proves completion of the configured Shadow verification policy, including any enabled fallback. It does not identify a person or prove account membership.

## Configuration

Use Node 24 with Shadow Ops installed and active. Use a stable page-pass signing secret shared across workers. Configure a separate random CSRF_SECRET of at least 32 characters on each worker. Set SHADOW_WISP_ACCESS_DB to the absolute path of a writable SQLite database in a private directory. The parent directory must exist. Leaving this setting unset retains the old unrestricted mode. Use consistent configuration across all workers.

On startup an empty database denies all hosts. Add exact lower-case hostnames without schemes, ports or paths. The table is checked on every grant and upgrade. Changes affect new connections immediately. Existing connections are not disconnected.

```sql
INSERT INTO wisp_hosts(hostname) VALUES ('app.example.com');
UPDATE wisp_hosts SET enabled = 0 WHERE hostname = 'app.example.com';
```

This list authorizes existing hosts. It does not provision DNS, TLS or virtual hosts. The reverse proxy must preserve Host, Origin and cookies. Protect the backend from direct access. Cookie-stripping CDNs, custom ports, cross-origin clients and single-file builds are unsupported. The independent HTTP/3 relay is disabled in this mode.

## Verification

On a staging host, check that the verified browser receives a CSRF token and a 204 grant before its first connection. The grant is a Secure, HttpOnly, host-only cookie, renewed by the shell. Its lifetime is ten minutes. The browser also needs a current page cookie on every new upgrade. A missing grant or a disabled host should produce 403. Avoid logging Cookie or X-CSRF-Token. Run the focused tests with `node --test test/wisp-access.test.mjs`.
