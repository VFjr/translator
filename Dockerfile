FROM node:24-slim AS frontend
WORKDIR /app
COPY frontend/package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --prefer-offline --maxsockets=2 --loglevel=http
COPY frontend/ ./
RUN npm run build

FROM python:3.14-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY backend/main.py backend/main.py
COPY --from=frontend /app/dist frontend/dist
USER 10001
CMD ["uvicorn", "backend.main:app", "--host", "0.0.0.0", "--port", "8000", "--ws-per-message-deflate", "false"]
