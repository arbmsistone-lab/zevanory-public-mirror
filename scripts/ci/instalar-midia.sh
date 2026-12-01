#!/usr/bin/env bash
# Instala as ferramentas de mídia do render (ffmpeg, OCR, fontes) e, se pedido, o alinhador, com tempo-limite e novas
# tentativas: um espelho apt lento ou o dpkg travado por atualização automática do runner não pendura mais o job
# (ensaio de 01/12: 25 min parado na instalação até o cancelamento). Só pacotes gratuitos do Ubuntu e do PyPI.
# Uso: scripts/ci/instalar-midia.sh "<pacotes apt>" "<pacotes pip, opcional>"
set -euo pipefail
PKGS="$1"; PIP="${2:-}"
APT=(-o Acquire::Retries=3 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 -o DPkg::Lock::Timeout=180)
ok=0
for i in 1 2 3; do
  # shellcheck disable=SC2086
  if timeout 300 sudo apt-get "${APT[@]}" update -qq && timeout 600 sudo apt-get "${APT[@]}" install -y $PKGS; then ok=1; break; fi
  echo "::warning title=INSTALACAO_MIDIA::apt tentativa $i falhou; nova tentativa"; sleep $((i * 15))
done
[ "$ok" = 1 ] || { echo "::error title=INSTALACAO_MIDIA::apt falhou 3 vezes"; exit 1; }
if [ -n "$PIP" ]; then
  # shellcheck disable=SC2086
  timeout 900 python3 -m pip install --user --timeout 60 --retries 5 $PIP
fi
echo "INSTALACAO_MIDIA=OK"
