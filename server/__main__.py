"""`python -m server` : lance l'API et la PWA sur http://127.0.0.1:8000."""

import uvicorn

from .main import create_app


def main() -> None:
    app = create_app()
    print(f"PWA et API servies sur http://localhost:8000 (base {app.state.db_path})")
    # Réglages par défaut d'uvicorn conservés : `proxy_headers=True` et confiance en `X-Forwarded-For`
    # venant de 127.0.0.1 (Caddy, ngrok sur la même machine) ; la limitation voit l'IP du vrai client.
    uvicorn.run(app, host="127.0.0.1", port=8000)


if __name__ == "__main__":
    main()
