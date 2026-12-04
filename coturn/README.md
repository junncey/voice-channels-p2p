# CoTURN Setup Guide

Set up `CoTURN` with Docker for NAT traversal and media relay in WebRTC applications.

---

## Installation Steps

### 1. Prepare Docker Compose

1. Copy the template:
    ```bash
    cp docker-compose.template.yml docker-compose.yml
    ```
2. Edit `docker-compose.yml` to fit your environment.
3. Use Let's Encrypt and Certbot for SSL certificates. Replace `YOUR.DOMAIN` in `docker-compose.yml` with your actual domain name.
    - Learn more about Let's Encrypt: [Click here](https://letsencrypt.org/).
    - Learn more about Certbot: [Click here](https://certbot.eff.org/).

### 2. Configure TURN Server

1. Copy the template:
    ```bash
    cp turnserver.template.conf turnserver.conf
    ```
2. Edit `turnserver.conf`:
    - Replace `YOUR.DOMAIN.NAME` with your domain.
    - Pick one credential mode and fill it in (see below).

    The template ships with time-limited credentials (recommended for the public internet):

    ```text
    server-name=example.com
    realm=example.com
    use-auth-secret
    static-auth-secret=<a long random secret>
    ```

    Use the same secret as `TURN_SERVER_SECRET` in the app's `.env`. For a trusted private network you can switch to a static account instead — delete the two lines above and uncomment `user=`:

    ```text
    server-name=example.com
    realm=example.com
    user=username:password
    ```

    Static credentials are sent to every browser that joins and never expire, so do not use them on the public internet.

### 3. Check the hardening section

The template ends the configuration with `denied-peer-ip` lines and `no-multicast-peers`. They stop anyone holding TURN credentials from relaying traffic into the server's private network. They assume the relay address is public: if the TURN server and the clients share a private network, remove the line covering that network.

### 4. Verify Files

Ensure `turnserver.conf` and `docker-compose.yml` are in the same directory.

### 5. Start the Server

Run:

```bash
docker-compose up -d
```

### 6. Check Logs (Optional)

Check logs to verify the server:

```bash
docker-compose logs -f <service_name>
```

---

## Notes

- Open ports (e.g., 3478, 5349 for TURN) on your firewall.
- Use secure credentials: a long random `static-auth-secret`, or a strong password for a static account.
- Test with a WebRTC application.

For the app side of the time-limited credential mode, see [docs/coturn.md](../docs/coturn.md).

For more, visit the [official documentation](https://docs.mirotalk.com/coturn/installation/).
