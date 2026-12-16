# Private relay

Use a trusted machine with Node 22+ and a private HTTPS domain. Run the following from this directory.

```sh
npm ci
PORT=8787 npm start
```

The server binds 127.0.0.1. Forward your private HTTPS origin to that port, including WebSocket upgrades for /relay. For a local TLS test, set TLS_KEY and TLS_CERT to your PEM file paths. Keep access restricted. Do not forward the desktop bridge or a debugging port.

1. In Personae, open a website, then Manage → Remote on its identity. Enter wss://your-host/relay and start. Enable session updates if needed.
2. Open https://your-host/ on the phone. Enter the new one-use pairing code. Only trust a controller you administer because its JavaScript handles the key.
3. Confirm requested actions locally. Page reads, a click by visible text, takeover requests and releasing control are supported. No scripts or files are exposed. Status messages carry the action name and state.
4. Stop the link on the desktop to revoke it. Links expire after 15 minutes. Reconnect with a fresh code after disconnection.

For an external service, import pair from client.mjs, then use await pair(endpoint, code, onNotification). Call peer.call('get_url') and peer.close() in a finally block. Keep codes out of logs. This repository supplies the relay and controller, not a hosted endpoint or Feishu bot.

### QR pairing

The desktop generates the QR code locally. The pairing secret travels in the URL fragment. The controller removes it from the address bar on load and fills the pairing field. Treat the QR image like the pairing code and keep it private. Use a trusted HTTPS controller and WSS relay. Manual code entry remains available.
