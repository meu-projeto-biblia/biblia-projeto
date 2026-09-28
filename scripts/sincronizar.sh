#!/data/data/com.termux/files/usr/bin/bash
# ============================================================================
#  sincronizar.sh — ponte entre o projeto canônico (cartão/memória interna) e o
#  workspace de build no home do Termux.
#
#  POR QUE ISSO EXISTE?
#  A pasta /sdcard/Download do Android é um sistema de arquivos FUSE (fuseblk)
#  que NÃO permite criar symlinks. O `npm install` precisa criar links em
#  node_modules/.bin — o que falha lá com "Permission denied". Portanto:
#
#     • PROJETO   → /sdcard/Download/Projeto Biblia   (todos os arquivos-fonte)
#     • BUILD     → ~/projeto-biblia                  (node_modules + dist)
#
#  Uso:
#    bash scripts/sincronizar.sh para-home     # copia o projeto para o home
#    bash scripts/sincronizar.sh para-sdcard   # devolve código/dist ao cartão
#    bash scripts/sincronizar.sh build         # para-home + npm install + build
#    bash scripts/sincronizar.sh status        # compara os dois lados
# ============================================================================
set -uo pipefail

PROJETO="/sdcard/Download/Projeto Biblia"
[ -d "$PROJETO" ] || PROJETO="/storage/emulated/0/Download/Projeto Biblia"
HOME_BUILD="${HOME:-/root}/projeto-biblia"
EXCLUIR=(--exclude=node_modules --exclude=.git --exclude=dist --exclude=.vite

         --exclude='*.log')

cortar() { sed "s|^|  |"; }

para_home() {
  echo "[1/2] Projeto → workspace de build ($HOME_BUILD)"
  mkdir -p "$HOME_BUILD"
  tar -C "$PROJETO" "${EXCLUIR[@]}" -cf - . | tar -C "$HOME_BUILD" -xf -
  echo "[2/2] Sincronizado. Arquivos: $(find "$HOME_BUILD" -type f -not -path '*/node_modules/*' | wc -l)"
}

para_sdcard() {
  echo "[1/2] Workspace → projeto no cartão"
  mkdir -p "$PROJETO"
  # public/data NUNCA volta do mirror: ele é a fonte (downloads/importações) e o
  # build apenas o copia para dist/. Isso evita sobrescrever dados recém-baixados.
  tar -C "$HOME_BUILD" "${EXCLUIR[@]}" --exclude=public/data -cf - . | tar -C "$PROJETO" -xf -
  echo "[2/2] Código sincronizado de volta (public/data preservado)."
  if [ -d "$HOME_BUILD/dist" ]; then
    rm -rf "$PROJETO/dist"
    cp -a "$HOME_BUILD/dist" "$PROJETO/dist"
    echo "      dist/ copiado ($(du -sh "$PROJETO/dist" | cut -f1))."
  fi
}

build() {
  para_home
  cd "$HOME_BUILD" || exit 1
  [ -d node_modules ] || npm install
  echo "Compilando (vite build)…"
  npm run build || exit 1
  para_sdcard
  echo "Build concluído."
}

status() {
  echo "Projeto : $PROJETO"
  echo "Build   : $HOME_BUILD"
  echo "Arquivos no projeto : $(find "$PROJETO" -type f -not -path '*/.git/*' | wc -l)"
  echo "Arquivos no build   : $(find "$HOME_BUILD" -type f -not -path '*/node_modules/*' -not -path '*/.git/*' | wc -l)"
  echo "node_modules        : $([ -d "$HOME_BUILD/node_modules" ] && echo presente || echo ausente)"
  echo "dist                : $([ -d "$HOME_BUILD/dist" ] && echo presente || echo ausente)"
}

case "${1:-build}" in
  para-home)  para_home ;;
  para-sdcard) para_sdcard ;;
  build)      build ;;
  status)     status ;;
  *) echo "Uso: bash scripts/sincronizar.sh [para-home|para-sdcard|build|status]"; exit 1 ;;
esac
