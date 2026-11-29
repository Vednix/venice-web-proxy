# Configure the Venice Web proxy

Copy the `skills/venice` folder of the [Venice Web Proxy repository](https://github.com/Vednix/venice-web-proxy/tree/main/skills/venice) into `~/.codex/skills` (Windows: `%USERPROFILE%\.codex\skills`), or into `CODEX_HOME/skills` if you use a custom Codex home, and restart Codex. The script requires Python 3.9 or later. Run the commands below from the skill folder. Use `python3` if that is the command available on your system.

If you need to host a proxy, see the [Venice Web Proxy installation guide](https://github.com/Vednix/venice-web-proxy#install). For an existing instance, ask your proxy administrator for the URL and confirm that you can reach it from your machine. The complete image workflow uses `GET /v1/images/models`, `POST /v1/images/generations`, and `POST /v1/images/edits`. Check that your deployment serves these routes. The optional text commands use `GET /v1/models` and `POST /v1/chat/completions`.

## Proxy without a key

```sh
python scripts/venice_image.py configure --url http://192.0.2.10:3456
python scripts/venice_image.py models
```

Replace the example IP and port with your own. The command also accepts hostnames, HTTPS URLs, and an optional trailing `/v1`. In an interactive terminal, run `configure` by itself to enter the URL, choose authentication, and optionally save a Bearer key to your system credential store.

## Proxy with a Bearer key

Use the key provided by your **proxy administrator**. Prefer HTTPS when sending a key over the network. The command below saves the URL and sets Bearer authentication.

```sh
python scripts/venice_image.py configure --url https://venice.example --auth bearer
```

Provide the key in either of these ways.

- Set the `VENICE_PROXY_API_KEY` environment variable in the environment that launches Codex. If Codex is already open, restart it so it can inherit the variable. The script checks this variable first.
- To store a key for future use, install the optional package with `python -m pip install keyring` and run `configure --url https://venice.example --auth bearer --save-key` in your terminal. The script hides the key as you type and stores it for that URL. This option requires a system credential store accessible to the Python interpreter running the script.

## Verify or change the URL

Run `python scripts/venice_image.py models` to test the image catalog. HTTP 401 or 403 indicates that the proxy rejected authentication or access. HTTP 404 may mean the proxy lacks an image catalog route or the URL prefix is incorrect. If the connection fails, check the IP, port, and access to the VM's network.

Run `configure` again to change the URL or authentication mode. The script saves these settings in `~/.venice-skill/config.json`. The key lives in your environment or system credential store. `VENICE_PROXY_URL` (with `VENICE_PROXY_API_KEY` for a key) in the environment that starts Codex replaces the saved settings, which suits a machine set up by a script.
