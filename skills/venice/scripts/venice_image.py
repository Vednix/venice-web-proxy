"""Use a configured Venice Web Proxy for images and text.

Generated and edited pictures are saved to disk; the script prints each
saved path, the seed when the proxy returns one, and a Markdown image line
the agent can put in its reply. Standard library only (Python 3.9+).
"""

import argparse
import base64
import binascii
import getpass
import json
import os
import sys
import tempfile
import time
import warnings
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, urlopen


CONFIG_PATH = Path.home() / ".venice-skill" / "config.json"
KEY_ENV = "VENICE_PROXY_API_KEY"
URL_ENV = "VENICE_PROXY_URL"  # skips the saved configuration when set
DEFAULT_DIR = "generated-images"
IMAGE_TIMEOUT = 300  # a picture takes from seconds to a minute or two
KEYRING_SERVICE = "codex-venice-proxy"
IMAGE_SUFFIXES = {
    "png": (".png",),
    "jpeg": (".jpg", ".jpeg"),
    "webp": (".webp",),
    "gif": (".gif",),
}


def image_format(data):
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return "png"
    if data.startswith(b"\xff\xd8\xff"):
        return "jpeg"
    if data.startswith(b"RIFF") and data[8:12] == b"WEBP":
        return "webp"
    if data.startswith((b"GIF87a", b"GIF89a")):
        return "gif"
    raise ValueError("The Venice Web API supports PNG, JPEG, WebP, and GIF images.")


def image_data_url(path):
    data = path.read_bytes()
    mime = f"image/{image_format(data)}"
    return f"data:{mime};base64,{base64.b64encode(data).decode('ascii')}"


def normalize_proxy_url(value):
    url = value.strip().rstrip("/")
    try:
        parts = urlsplit(url)
        if any(char.isspace() for char in url) or any(char in url for char in "?#"):
            raise ValueError
        if parts.scheme not in ("http", "https") or not parts.hostname or parts.username is not None:
            raise ValueError
        if parts.port == 0:
            raise ValueError
    except ValueError:
        raise ValueError("Enter an HTTP(S) proxy URL without credentials, a query string, or a fragment.") from None
    return url.removesuffix("/v1") if parts.path.endswith("/v1") else url


def keyring_backend():
    try:
        import keyring
    except ImportError:
        raise ValueError("Run python -m pip install keyring to use the system credential store.") from None
    return keyring


def configure(url, auth, save_key):
    if url is None:
        if not sys.stdin.isatty():
            raise ValueError("Set the URL with configure --url <proxy-url>.")
        url = input("Venice proxy URL (include the IP or hostname and port): ")
        if auth is None:
            answer = input("Authentication [none/bearer, default none]: ").strip().lower()
            auth = answer or "none"
        if auth == "bearer" and not save_key:
            answer = input("Save the key to the system credential store now? [y/N]: ").strip().lower()
            save_key = answer in ("y", "yes")
    auth = auth or "none"
    if auth not in ("none", "bearer"):
        raise ValueError("Choose none or bearer for authentication.")
    url = normalize_proxy_url(url)

    if save_key:
        if auth != "bearer" or not sys.stdin.isatty():
            raise ValueError("Use --auth bearer --save-key in an interactive terminal.")
        keyring = keyring_backend()
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("error", getpass.GetPassWarning)
                key = getpass.getpass("Proxy Bearer key: ").strip()
        except getpass.GetPassWarning:
            raise ValueError("This terminal could not hide the key as you type.") from None
        if not key:
            raise ValueError("The key is empty.")
        try:
            keyring.set_password(KEYRING_SERVICE, url, key)
        except keyring.errors.KeyringError:
            raise ValueError(f"The system credential store is unavailable. Use the {KEY_ENV} environment variable.") from None

    CONFIG_PATH.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(dir=CONFIG_PATH.parent)
    temporary_path = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as file:
            json.dump({"url": url, "auth": auth}, file, indent=2)
            file.write("\n")
        temporary_path.replace(CONFIG_PATH)
    finally:
        temporary_path.unlink(missing_ok=True)
    print(f"Venice proxy configured: {url} (authentication: {auth}).")


def proxy_settings():
    if os.environ.get(URL_ENV, "").strip():
        url = normalize_proxy_url(os.environ[URL_ENV])
        auth = "bearer" if os.environ.get(KEY_ENV, "").strip() else "none"
        return (url, None) if auth == "none" else (url, os.environ[KEY_ENV].strip())
    try:
        settings = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
        url = normalize_proxy_url(settings["url"])
        auth = settings["auth"]
        if auth not in ("none", "bearer"):
            raise ValueError
    except FileNotFoundError:
        raise ValueError(f"The Venice proxy is not configured. Run configure --url <proxy-url> (or set {URL_ENV}).") from None
    except (ValueError, TypeError, AttributeError, KeyError):
        raise ValueError("The proxy configuration is invalid. Run configure again.") from None
    if auth == "none":
        return url, None

    key = os.environ.get(KEY_ENV, "").strip()
    if not key:
        try:
            import keyring
        except ImportError:
            pass
        else:
            try:
                key = keyring.get_password(KEYRING_SERVICE, url)
            except keyring.errors.KeyringError:
                pass
    if not key:
        raise ValueError(f"The proxy key is missing. Set {KEY_ENV} or run configure with --auth bearer --save-key.")
    if any(char.isspace() for char in key) or not key.isascii():
        raise ValueError("Invalid Bearer key. Enter the key value without the Bearer prefix.")
    return url, key


def request_json(proxy, endpoint, payload=None, timeout=15):
    url, key = proxy
    request = Request(f"{url}{endpoint}")
    if payload is not None:
        request.data = json.dumps(payload).encode("utf-8")
        request.add_header("Content-Type", "application/json")
    if key:
        request.add_unredirected_header("Authorization", f"Bearer {key}")
    try:
        with urlopen(request, timeout=timeout) as response:
            return json.load(response)
    except HTTPError as error:
        code = None
        with error:
            try:
                body = json.load(error).get("error")
                message = body.get("message") if isinstance(body, dict) else body
                code = body.get("code") if isinstance(body, dict) else None
            except (ValueError, AttributeError):
                message = None
        message = str(message or error.reason)
        if key:
            message = message.replace(key, "[redacted]")
        if code == "content_policy_violation":
            # the proxy turns Venice's black or flagged pictures into this error
            raise ValueError(f"Venice refused or failed this picture (HTTP {error.code}, content_policy_violation): {message}") from None
        raise ValueError(f"Venice HTTP {error.code} at {endpoint}: {message}") from None
    except TimeoutError:
        raise ValueError(f"The proxy did not answer {endpoint} within {timeout} s.") from None


def request_images(proxy, endpoint, payload):
    """All pictures of one request, as (bytes, seed) pairs."""
    result = request_json(proxy, f"/v1/images/{endpoint}", payload, timeout=IMAGE_TIMEOUT)
    try:
        items = result["data"]
        images = [(base64.b64decode(item["b64_json"], validate=True), item.get("seed")) for item in items]
    except (KeyError, TypeError, binascii.Error) as error:
        raise ValueError("Venice did not return a valid base64 image.") from error
    if not images:
        raise ValueError("The proxy answered without a picture.")
    return images


def output_paths(output, model, count, formats):
    """Where each picture goes: a file, a folder, or ./generated-images by default."""
    if output is None or output.is_dir() or not output.suffix:
        folder = (output or Path(DEFAULT_DIR)).resolve()
        folder.mkdir(parents=True, exist_ok=True)
        stamp = time.strftime("%Y%m%d-%H%M%S")
        safe = "".join(char if char.isalnum() or char in "._-" else "_" for char in (model or "image"))
        names = [f"{stamp}-{safe}{f'-{index + 1}' if count > 1 else ''}" for index in range(count)]
        paths = [folder / name for name in names]
    else:
        base = output.resolve()
        if not base.parent.is_dir():
            raise ValueError(f"The output directory does not exist: {base.parent}")
        paths = [base if count == 1 else base.with_name(f"{base.stem}-{index + 1}{base.suffix}") for index in range(count)]
    final = []
    for path, kind in zip(paths, formats):
        suffixes = IMAGE_SUFFIXES[kind]
        path = path if path.suffix.lower() in suffixes else path.with_suffix(suffixes[0])
        if path.exists():
            raise ValueError(f"The output file already exists: {path}")
        final.append(path)
    return final


def add_generation_options(parser):
    dimensions = parser.add_mutually_exclusive_group()
    dimensions.add_argument("--size", help="Dimensions in pixels, such as 768x512")
    dimensions.add_argument("--aspect-ratio", help="Aspect ratio, such as 16:9")
    parser.add_argument("--resolution", choices=("1K", "2K"), help="Krea resolution")
    parser.add_argument("--seed", type=int, help="Integer from 0 to 999999999")
    parser.add_argument("--negative-prompt")
    parser.add_argument("--watermark", choices=("hide", "show"), help="Venice default: hide")
    parser.add_argument("--steps", type=int)
    parser.add_argument("--cfg-scale", type=float)
    parser.add_argument("--style-preset")
    parser.add_argument("--output-format", choices=("png", "webp"))
    parser.add_argument("--embed-exif", action=argparse.BooleanOptionalAction, default=None)
    parser.add_argument("--safe-mode", choices=("on", "off"), help="Venice safety filter. Default: on")


def generation_options(args):
    fields = (
        "size", "aspect_ratio", "resolution", "seed", "negative_prompt", "steps",
        "cfg_scale", "style_preset", "output_format", "embed_exif",
    )
    options = {field: getattr(args, field) for field in fields if getattr(args, field) is not None}
    if args.watermark is not None:
        options["hide_watermark"] = args.watermark == "hide"
    if args.safe_mode is not None:
        options["safe_mode"] = args.safe_mode == "on"
    return options


def list_models(proxy, operation, model):
    catalog = request_json(proxy, "/v1/images/models")
    if operation or model:
        groups = [operation] if operation else ["generation", "edit"]
        selection = {"route": catalog["route"]}
        for group in groups:
            entry = catalog[group]
            rows = [row for row in entry["data"] if model is None or row["id"] == model]
            if rows or model is None:
                selection[group] = {**entry, "data": rows}
        if len(selection) == 1:
            raise ValueError(f"Image model unavailable on this route: {model}")
        catalog = selection
    print(json.dumps(catalog, indent=2, ensure_ascii=True))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    setup = modes.add_parser("configure", help="Save the proxy URL and authentication mode")
    setup.add_argument("--url", help="Base URL of the proxy, with or without /v1")
    setup.add_argument("--auth", choices=("none", "bearer"))
    setup.add_argument("--save-key", action="store_true", help="Prompt for the Bearer key and save it in the system credential store")
    modes.add_parser("health", help="Check proxy health")
    modes.add_parser("text-models", help="List the proxy's text models")
    modes.add_parser("usage", help="Pictures generated and edited today, the daily limits and when they reset")
    chat = modes.add_parser("chat", help="Send a message to the selected text model")
    chat.add_argument("--model", required=True)
    chat.add_argument("--prompt", required=True)
    catalog = modes.add_parser("models", help="List the proxy's image models")
    catalog.add_argument("--operation", choices=("generation", "edit"))
    catalog.add_argument("--model")
    for action in ("generate", "edit"):
        mode = modes.add_parser(action)
        mode.add_argument("--prompt", required=True)
        mode.add_argument("--model")
        mode.add_argument("--output", type=Path, help=f"File or folder for the picture (default: ./{DEFAULT_DIR})")
        if action == "generate":
            mode.add_argument("--n", type=int, default=1, choices=range(1, 5), metavar="1-4", help="How many pictures")
            add_generation_options(mode)
        else:
            mode.add_argument("--image", required=True, action="append", type=Path)
    args = parser.parse_args()
    try:
        if args.mode == "configure":
            configure(args.url, args.auth, args.save_key)
            return
        proxy = proxy_settings()
        if args.mode == "models":
            list_models(proxy, args.operation, args.model)
            return
        if args.mode in ("health", "text-models", "usage"):
            endpoint = {"health": "/health", "text-models": "/v1/models", "usage": "/v1/usage"}[args.mode]
            print(json.dumps(request_json(proxy, endpoint), indent=2, ensure_ascii=True))
            return
        if args.mode == "chat":
            payload = {
                "model": args.model,
                "messages": [{"role": "user", "content": args.prompt}],
                "stream": False,
            }
            result = request_json(proxy, "/v1/chat/completions", payload, timeout=120)
            print(json.dumps(result, indent=2, ensure_ascii=True))
            return
        if not args.prompt.strip():
            raise ValueError("The prompt is empty.")
        payload = {"prompt": args.prompt, "n": 1, "response_format": "b64_json"}
        if args.model:
            payload["model"] = args.model
        if args.mode == "generate":
            endpoint = "generations"
            payload["n"] = args.n
            payload.update(generation_options(args))
        else:
            endpoint = "edits"
            payload["images"] = [image_data_url(path) for path in args.image]

        images = request_images(proxy, endpoint, payload)
        paths = output_paths(args.output, args.model or ("edit" if args.mode == "edit" else "image"), len(images), [image_format(data) for data, _ in images])
        saved = []
        for path, (data, seed) in zip(paths, images):
            with path.open("xb") as file:
                file.write(data)
            saved.append((path, seed))
    except (EOFError, OSError, URLError, ValueError) as error:
        parser.exit(1, f"{error}\n")

    # one line per picture, then the Markdown that shows them in the chat
    for path, seed in saved:
        print(f"{path}" + (f"  (seed {seed})" if seed is not None else ""))
    print()
    for path, _ in saved:
        print(f"![{path.name}]({path.as_posix()})")


if __name__ == "__main__":
    main()

