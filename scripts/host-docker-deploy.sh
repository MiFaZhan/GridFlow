#!/usr/bin/env bash
# 宿主机 Docker Compose 生产发布脚本
# 特性：
#   1. 解压制品包后立即删除临时 tgz，避免残留
#   2. 通过 EXIT trap 确保无论发布成功或失败，均在用完后立即清理 Docker BuildKit 构建缓存与悬空旧镜像
#   3. 绝不使用 --volumes，不影响运行中容器与持久化数据卷

set -euo pipefail

APP_DIR="${APP_DIR:-/opt/gridflow/app}"
PKG_PATH="${PKG_PATH:-/opt/gridflow/gridflow.tgz}"

cleanup_docker_cache() {
  rm -f "$PKG_PATH" >/dev/null 2>&1 || true
  echo "清理本次 Docker 构建缓存与悬空旧镜像..."
  docker builder prune -af >/dev/null 2>&1 || true
  docker image prune -f >/dev/null 2>&1 || true
  df -h / /var/lib/docker 2>/dev/null | awk 'NR==1 || !seen[$1]++' || true
}
trap cleanup_docker_cache EXIT

mkdir -p "$APP_DIR"
if [ ! -f "$APP_DIR/.env.production" ]; then
  echo "[ERROR] 缺少生产环境配置文件: $APP_DIR/.env.production"
  echo "请先将本地已填好的 .env.production 上传至服务器该路径后再运行发布脚本。"
  exit 1
fi

rm -rf "$APP_DIR/apps" "$APP_DIR/packages" "$APP_DIR/release"
tar -zxf "$PKG_PATH" -C "$APP_DIR"
rm -f "$PKG_PATH"
if [ -d "$APP_DIR/release" ] && [ -f "$APP_DIR/release/docker-compose.yml" ]; then
  cp -a "$APP_DIR/release/." "$APP_DIR/"
  rm -rf "$APP_DIR/release"
fi

cd "$APP_DIR"
if docker compose version >/dev/null 2>&1; then
  COMPOSE_CMD="docker compose"
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE_CMD="docker-compose"
else
  echo "[ERROR] 服务器未安装 docker compose"
  exit 1
fi

DOCKERFILE=Dockerfile.runtime $COMPOSE_CMD --env-file .env.production up -d --build

APP_PORT=$( (grep -E '^APP_PORT=' .env.production || true) | tail -n 1 | cut -d'=' -f2 | tr -d ' "\r' )
APP_PORT=${APP_PORT:-3001}
echo "等待服务健康检查 http://127.0.0.1:${APP_PORT}/api/health ..."
for i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:${APP_PORT}/api/health" >/dev/null 2>&1; then
    echo "部署成功，健康检查通过！"
    exit 0
  fi
  sleep 2
done

echo "[ERROR] 健康检查超时，最近 80 行容器日志如下："
docker logs --tail 80 proj-manager || true
exit 1
