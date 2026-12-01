#!/usr/bin/env bash
# Instala as ferramentas de mídia do render (ffmpeg, OCR, fontes) e, se pedido, o alinhador, com tempo-limite e novas
# tentativas: um espelho apt lento ou o dpkg travado por atualização automática do runner não pendura mais o job
# (ensaio de 01/12: 25 min parado na instalação até o cancelamento). Só pacotes gratuitos do Ubuntu e do PyPI.
# O tempo-limite roda DENTRO do sudo (sudo timeout ...): "timeout sudo apt-get" não derrubava o apt-get (o sinal para o
# sudo não chegava ao filho; CI do #1126: download parado 20 min com o timeout de 600 s vivo). -k mata se o TERM falhar.
# Pior caso: 3 x (90 + 240) s + esperas = ~17 min, dentro dos 20 min do passo.
# Uso: scripts/ci/instalar-midia.sh "<pacotes apt>" "<pacotes pip, opcional>"
set -euo pipefail
PKGS="$1"; PIP="${2:-}"
APT=(-o Acquire::Retries=3 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30 -o DPkg::Lock::Timeout=60)
ok=0
for i in 1 2 3; do
  # shellcheck disable=SC2086
  if sudo timeout -k 20 90 apt-get "${APT[@]}" update -qq && sudo timeout -k 20 240 apt-get "${APT[@]}" install -y $PKGS; then ok=1; break; fi
  echo "::warning title=INSTALACAO_MIDIA::apt tentativa $i falhou; nova tentativa"; sleep $((i * 10))
done
[ "$ok" = 1 ] || { echo "::error title=INSTALACAO_MIDIA::apt falhou 3 vezes"; exit 1; }
if [ -n "$PIP" ]; then
  # shellcheck disable=SC2086
  timeout -k 20 600 python3 -m pip install --user --timeout 60 --retries 5 $PIP
fi
echo "INSTALACAO_MIDIA=OK"
