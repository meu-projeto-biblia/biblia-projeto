/**
 * ============================================================================
 *  generate-icons.mjs — gera os ícones PNG do PWA sem dependências
 *  (npm run icons)  →  public/icons/icon-{180,192,512,maskable-512}.png
 *  Escreve PNG RGBA de verdade (IHDR/IDAT/IEND + zlib) desenhando à mão:
 *  livro aberto dourado sobre fundo escuro (compatível com Material 3).
 * ============================================================================
 */
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DESTINO = path.join(RAIZ, 'public', 'icons');

// ---------------------------------------------------------------- PNG encoder
const TABELA_CRC = (() => {
  const tabela = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tabela[n] = c;
  }
  return tabela;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = TABELA_CRC[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(tipo, dados) {
  const comprimento = Buffer.alloc(4);
  comprimento.writeUInt32BE(dados.length, 0);
  const corpo = Buffer.concat([Buffer.from(tipo, 'ascii'), dados]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(corpo), 0);
  return Buffer.concat([comprimento, corpo, crc]);
}

function codificarPng(largura, altura, rgba) {
  const assinatura = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(largura, 0);
  ihdr.writeUInt32BE(altura, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const linhas = Buffer.alloc((largura * 4 + 1) * altura);
  for (let y = 0; y < altura; y += 1) {
    const base = y * (largura * 4 + 1);
    linhas[base] = 0; // filtro None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * largura * 4, largura * 4).copy(linhas, base + 1);
  }

  return Buffer.concat([
    assinatura,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(linhas, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ------------------------------------------------------------------ mini-canvas
function criarTela(largura, altura) {
  const pixels = new Uint8Array(largura * altura * 4);

  const misturar = (x, y, [r, g, b], alfa = 1) => {
    if (x < 0 || y < 0 || x >= largura || y >= altura || alfa <= 0) return;
    const i = (y * largura + x) * 4;
    const a = Math.min(1, alfa);
    pixels[i] = Math.round(pixels[i] * (1 - a) + r * a);
    pixels[i + 1] = Math.round(pixels[i + 1] * (1 - a) + g * a);
    pixels[i + 2] = Math.round(pixels[i + 2] * (1 - a) + b * a);
    pixels[i + 3] = Math.round(Math.max(pixels[i + 3], a * 255));
  };

  return {
    pixels,
    largura,
    altura,
    misturar,
    /** Retângulo com cantos arredondados. */
    retangulo(x0, y0, x1, y1, cor, raio = 0, alfa = 1) {
      for (let y = Math.floor(y0); y < Math.ceil(y1); y += 1) {
        for (let x = Math.floor(x0); x < Math.ceil(x1); x += 1) {
          if (raio > 0) {
            const dx = Math.max(x0 + raio - x, x - (x1 - 1 - raio), 0);
            const dy = Math.max(y0 + raio - y, y - (y1 - 1 - raio), 0);
            if (dx * dx + dy * dy > raio * raio) continue;
          }
          misturar(x, y, cor, alfa);
        }
      }
    },
    /** Linha grossa (usada para o traço dourado e o símbolo). */
    linha(x0, y0, x1, y1, espessura, cor, alfa = 1) {
      const passos = Math.ceil(Math.hypot(x1 - x0, y1 - y0) * 2) + 1;
      const raio = espessura / 2;
      for (let s = 0; s <= passos; s += 1) {
        const t = s / passos;
        const cx = x0 + (x1 - x0) * t;
        const cy = y0 + (y1 - y0) * t;
        for (let y = Math.floor(cy - raio); y <= Math.ceil(cy + raio); y += 1) {
          for (let x = Math.floor(cx - raio); x <= Math.ceil(cx + raio); x += 1) {
            const dx = x - cx;
            const dy = y - cy;
            const d = Math.hypot(dx, dy);
            if (d <= raio) misturar(x, y, cor, alfa);
          }
        }
      }
    },
  };
}

// ------------------------------------------------------------------ desenho
const ESCURO = [18, 19, 24];
const ESCURO_2 = [35, 36, 43];
const DOURADO = [201, 162, 39];
const DOURADO_CLARO = [240, 220, 154];
const CREME = [245, 241, 230];

/**
 * Desenha a arte do ícone (livro aberto dourado + cruz) num canvas quadrado.
 * @param {number} tamanho
 * @param {boolean} maskable  reserva a "safe zone" de 20% do Material 3
 */
function desenhar(tamanho, maskable = false) {
  const tela = criarTela(tamanho, tamanho);
  const u = tamanho / 100; // unidade relativa (100x100)
  const margem = maskable ? 18 : 6;
  const dim = 100 - margem * 2;

  // fundo com gradiente vertical aproximado
  for (let y = 0; y < tamanho; y += 1) {
    const t = y / tamanho;
    const cor = [0, 1, 2].map((i) => Math.round(ESCURO_2[i] * (1 - t) + ESCURO[i] * t));
    tela.retangulo(0, y, tamanho, y + 1, cor, 0, 1);
  }
  // cantos arredondados (mascarados depois, se maskable)
  tela.retangulo(margem * u, margem * u, (100 - margem) * u, (100 - margem) * u, ESCURO, tamanho * 0.18, 0.92);

  const cx = 50 * u;
  const topo = (margem + 16) * u;
  const base = (100 - margem - 14) * u;
  const meio = cx;

  // páginas do livro (duas folhas, levemente inclinadas)
  tela.retangulo(margem * u + 6 * u, topo, meio - 1 * u, base, CREME, 3 * u, 0.92);
  tela.retangulo(meio + 1 * u, topo, (100 - margem) * u - 6 * u, base, CREME, 3 * u, 0.92);
  // lombada
  tela.retangulo(meio - 1.4 * u, topo, meio + 1.4 * u, base, DOURADO, 1.2 * u, 0.95);

  // contorno dourado das páginas
  const linhasPagina = [
    [margem * u + 8 * u, topo + 6 * u, meio - 4 * u, topo + 6 * u],
    [meio + 4 * u, topo + 6 * u, (100 - margem) * u - 8 * u, topo + 6 * u],
    [margem * u + 8 * u, base - 8 * u, meio - 4 * u, base - 8 * u],
    [meio + 4 * u, base - 8 * u, (100 - margem) * u - 8 * u, base - 8 * u],
  ];
  linhasPagina.forEach(([x0, y0, x1, y1]) => tela.linha(x0, y0, x1, y1, Math.max(1, 0.7 * u), DOURADO, 0.35));

  // cruz central (símbolo do app)
  const alturaCruz = dim * 0.34 * u;
  const larguraBarra = Math.max(2, dim * 0.075 * u);
  const centroY = (topo + base) / 2;
  tela.linha(meio, centroY - alturaCruz / 2, meio, centroY + alturaCruz / 2, larguraBarra, DOURADO, 1);
  tela.linha(meio - alturaCruz * 0.34, centroY - alturaCruz * 0.06, meio + alturaCruz * 0.34, centroY - alturaCruz * 0.06,
    larguraBarra, DOURADO, 1);
  tela.linha(meio, centroY - alturaCruz / 2, meio, centroY + alturaCruz / 2, larguraBarra * 0.45, DOURADO_CLARO, 0.65);

  return tela;
}

/**
 * Badge da notificação (Android): silhueta BRANCA em fundo TRANSPARENTE.
 *
 * O Android usa o canal alfa do badge como máscara ao desenhar o ícone
 * pequeno — uma imagem colorida/opaca (como o icon-192.png) vira um QUADRADO
 * BRANCO. Por isso aqui não há fundo: só a cruz branca.
 */
function desenharBadge(tamanho) {
  const tela = criarTela(tamanho, tamanho);
  const u = tamanho / 100;
  const BRANCO = [255, 255, 255];
  const centro = 50 * u;
  const altura = 80 * u;
  const barra = 15 * u;
  const topo = ((100 - altura) / 2) * u;
  const base = topo + altura;

  // haste vertical
  tela.linha(centro, topo, centro, base, barra, BRANCO, 1);
  // travessão horizontal (um pouco acima do centro, como a cruz do app)
  const yTravessa = topo + altura * 0.33;
  const meiaLargura = altura * 0.33;
  tela.linha(centro - meiaLargura, yTravessa, centro + meiaLargura, yTravessa, barra, BRANCO, 1);

  return tela;
}

// -------------------------------------------------------------------- executar
mkdirSync(DESTINO, { recursive: true });

const alvos = [
  ['icon-192.png', 192, false],
  ['icon-512.png', 512, false],
  ['icon-maskable-512.png', 512, true],
  ['apple-touch-icon.png', 180, false],
  ['favicon-64.png', 64, false],
];

for (const [nome, tamanho, maskable] of alvos) {
  const tela = desenhar(tamanho, maskable);
  const png = codificarPng(tamanho, tamanho, tela.pixels);
  const destino = path.join(DESTINO, nome);
  writeFileSync(destino, png);
  console.log(`  ${nome.padEnd(26)} ${tamanho}x${tamanho} ${(png.length / 1024).toFixed(1)} KB`);
}

// Badge da notificação (Android): silhueta branca sem fundo — nunca use o
// ícone colorido aqui, senão o sistema desenha um quadrado branco.
{
  const tamanho = 96;
  const tela = desenharBadge(tamanho);
  const png = codificarPng(tamanho, tamanho, tela.pixels);
  writeFileSync(path.join(DESTINO, 'badge-96.png'), png);
  console.log(`  ${'badge-96.png'.padEnd(26)} ${tamanho}x${tamanho} ${(png.length / 1024).toFixed(1)} KB`);
}

console.log(`\nÍcones gerados em ${DESTINO}`);
