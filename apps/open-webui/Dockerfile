# 639G: Open WebUI (slim: no bundled local models; embeddings come from Workers AI), pinned.
# Keep the tag equal to OPEN_WEBUI_IMAGE_REF in src/apps.ts (a test checks it).
FROM ghcr.io/open-webui/open-webui:v0.13.3-slim
# Keeps Harbor's model connection current (Open WebUI stores its first settings and ignores later ones).
COPY harbor_connection.py /app/backend/harbor_connection.py
CMD ["bash", "-c", "python3 harbor_connection.py || true; exec bash start.sh"]
