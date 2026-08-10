# Pressão — foto do aparelho → planilha no Google Drive

App de iPhone (PWA) para controle de pressão arterial. Você fotografa o visor do
aparelho, o app lê os números e grava a medição — dia, hora, sistólica,
diastólica e pulso — direto numa planilha sua no Google Drive.

**Endereço:** `https://www.kalque.com/pressao/`
No Safari, **Compartilhar → Adicionar à Tela de Início** e ele vira ícone, abre
em tela cheia e funciona offline.

## Como funciona

| | |
|---|---|
| Leitura da foto | roda dentro do iPhone (`ocr.js`), sem rede, sem chave de API, sem custo |
| Planilha | Google Apps Script publicado como app da web na sua própria conta |
| Dados | guardados no aparelho + na sua planilha; nada passa por servidor de terceiros |
| Offline | medições entram numa fila e sobem sozinhas quando a rede volta |

## Configuração (uma vez)

O passo a passo completo está dentro do app, na aba **Ajustes**, com botão para
copiar o código. Em resumo:

1. Crie uma planilha no Google Drive (`sheets.new`).
2. **Extensões → Apps Script**, cole o conteúdo de [`apps-script.gs`](apps-script.gs).
3. Troque `TOKEN` por uma senha sua.
4. **Implantar → Nova implantação → App da Web**, executando como *Eu*, acesso
   para *Qualquer pessoa*.
5. Cole no app a URL que termina em `/exec` e o mesmo token.

A planilha ganha as colunas: ID, Data, Hora, Sistólica, Diastólica, Pulso,
Classificação, Braço, Observação, Origem, Foto e Registrado em — com a linha
colorida conforme a classificação. Se você deixar a opção ligada, a foto também
vai para uma pasta no Drive e o link entra na linha.

## Por que um leitor próprio em vez de OCR pronto

Visor de aparelho de pressão é display de 7 segmentos, e OCR genérico não lê
isso: os modelos são treinados em tipografia, enquanto o dígito aqui é um
conjunto de barras soltas. Medido neste repositório, o Tesseract acertou
**0 de 7** leituras mesmo recebendo a imagem já binarizada e limpa.

`ocr.js` decodifica a geometria em vez de reconhecer glifos: acha as caixas dos
dígitos e mede quais dos sete traços estão acesos. Três detalhes fizeram a
diferença:

- **Faixas partidas ao meio.** Quando o traço central está apagado (1, 0, 7),
  sobra uma fileira inteira sem tinta *dentro* do dígito, e a segmentação por
  linhas rachava o número. A distância separa esse vão do espaço entre as linhas
  do visor.
- **Inclinação.** Estimar o ângulo pelo perfil de projeção — a receita clássica
  para texto — não funciona: a grade de pixels faz o ângulo zero vencer sempre.
  A busca testa vários ângulos e usa como critério o próprio resultado da
  decodificação.
- **Consenso.** Uma leitura errada aparece num ângulo só; a certa se repete em
  vários. A escolha final soma a qualidade por resultado repetido, em vez de
  confiar na melhor tentativa isolada.

## Testes

```sh
node pressao/test/run.js
```

Sem dependências. `test/display.js` desenha visores de 7 segmentos sintéticos e
o teste os degrada como uma foto de celular degradaria — inclinação até 12°,
luz desigual, borrão, ruído, perspectiva, recorte torto, baixa resolução, visor
de LED claro sobre escuro — em 18 cenários × 10 medições.

Resultado atual: **~98% de leituras exatas** (177–178 de 180; o ruído das fotos é
sorteado, então oscila um pouco entre execuções), ~0,4 s por leitura. O teste
falha se cair abaixo de 95%.

Isso mede o algoritmo contra visores sintéticos, não contra o seu aparelho de
verdade — por isso o app sempre mostra os números para você conferir antes de
salvar, e nunca grava sozinho.

## Arquivos

| | |
|---|---|
| `index.html` | o app inteiro: captura, recorte, formulário, histórico, ajustes |
| `ocr.js` | leitor de display de 7 segmentos |
| `apps-script.gs` | backend para colar no Apps Script da sua planilha |
| `sw.js`, `manifest.webmanifest` | instalação na tela de início e uso offline |
| `test/` | testes do leitor |

---

Registro pessoal — não substitui avaliação médica.
