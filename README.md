# Arquivo de Tarefas

Sistema web para equipes organizarem tarefas, arquivos, anotações e referências visuais. Foi desenvolvido em **Python + Flask**, com páginas em **HTML**, estilos em **CSS** e interações em **JavaScript**.

## O que já está incluído

- login individual para cada membro da equipe;
- primeiro acesso para criação da conta administradora;
- cadastro de usuários pelo administrador;
- tarefas com título, descrição, solicitante, responsável e status;
- estados **Em processo**, **Aguardando** e **Realizada**;
- exclusão permanente de qualquer tarefa pelo administrador, com confirmação;
- data de criação automática;
- prazo automático para as 23h59 do último dia do mês da criação;
- anotações da equipe com autor, data e horário;
- envio de vários arquivos por tarefa;
- classificação automática por extensão: imagens, textos, Excel/planilhas, Photoshop, Illustrator, vetores, documentos, apresentações, vídeos, áudios, compactados e outros;
- visualização de imagens e download protegido por login;
- storyboard visual por tarefa, inspirado no fluxo do PureRef;
- imagens soltas no painel, sem cartão ou legenda permanente, além de arquivos e notas adesivas que podem ser arrastados e redimensionados;
- menu flutuante acima da imagem selecionada com nome, formato, tamanho, download e controles de rotação;
- rotação livre das imagens por controle de ângulo e botões de 90° para a esquerda ou para a direita;
- zoom, movimentação do painel, enquadramento e organização automática;
- modo **Caneta**, que congela o conteúdo ao fundo e permite desenhar por cima;
- camada da Caneta cobrindo toda a área visível, independentemente do zoom ou da posição do painel;
- círculo, quadrado e seta dentro da Caneta, escolhendo apenas a cor;
- formas vetoriais persistentes em uma camada separada dos traços livres;
- ferramenta de texto dentro da Caneta, com várias linhas, cor escolhida e posicionamento por clique;
- textos da Caneta persistentes em uma camada própria, separada das formas e dos traços;
- pincel com cor, espessura e opacidade geral;
- degradê com cor inicial, cor final, direção de 0° a 360° e intensidade;
- opacidade individual da cor inicial e da cor final;
- salvamento persistente da posição dos itens e dos desenhos;
- layout adaptado para computador e celular;
- configuração pronta para Railway.

## Executar no Windows

1. Instale o Python 3.12 ou mais recente.
2. Abra o Prompt de Comando dentro desta pasta.
3. Crie o ambiente virtual:

```bat
python -m venv venv
```

4. Ative o ambiente:

```bat
venv\Scripts\activate
```

5. Instale as dependências:

```bat
pip install -r requirements.txt
```

6. Inicie o sistema:

```bat
python app.py
```

7. Acesse `http://127.0.0.1:5000` no navegador.

Na primeira abertura, o sistema solicitará a criação da conta administradora. Depois, use o menu **Equipe** para criar as contas dos outros usuários.

## Publicar no Railway

### 1. Envie o projeto ao GitHub

Crie um repositório e envie todos os arquivos desta pasta, exceto a pasta local `data`.

### 2. Crie o serviço

No Railway:

1. selecione **New Project**;
2. escolha **Deploy from GitHub Repo**;
3. selecione o repositório deste sistema.

O arquivo `railway.toml` já contém o comando de início e o teste de saúde do serviço.

### 3. Crie um volume persistente — etapa obrigatória

Sem volume, o Railway poderá apagar o banco e os arquivos enviados durante um novo deploy.

1. abra o serviço no Railway;
2. vá em **Volumes**;
3. adicione um volume;
4. use o caminho de montagem:

```text
/app/data
```

### 4. Configure as variáveis

Na seção **Variables**, adicione:

```text
DATA_DIR=/app/data
APP_TIMEZONE=America/Sao_Paulo
MAX_UPLOAD_MB=100
COOKIE_SECURE=1
SECRET_KEY=COLOQUE_UMA_CHAVE_LONGA_E_ALEATORIA_AQUI
```

Para gerar uma `SECRET_KEY` segura no seu computador:

```bash
python -c "import secrets; print(secrets.token_hex(32))"
```

O Railway cria a variável `PORT` automaticamente. Não é necessário cadastrá-la.

### 5. Abra o endereço publicado

Depois do deploy, abra o domínio fornecido pelo Railway e crie a primeira conta administradora.

## Onde os dados ficam salvos

Por padrão, o sistema utiliza:

```text
data/tarefas.db
data/uploads/
```

No Railway, com `DATA_DIR=/app/data`, o banco e os uploads permanecem no volume entre os deploys.

## Estrutura principal

```text
app.py                  servidor Python e banco SQLite
templates/              páginas HTML
static/css/style.css    identidade visual e responsividade
static/js/app.js        recursos gerais da interface
static/js/board.js      storyboard, zoom, Caneta e degradês
requirements.txt        dependências Python
Procfile                comando alternativo de inicialização
railway.toml            configuração do Railway
```

## Observações importantes

- O servidor está configurado com um processo Gunicorn e múltiplas threads para trabalhar com SQLite com segurança.
- O limite padrão considera o total de cada requisição de upload. Altere `MAX_UPLOAD_MB` se precisar enviar arquivos maiores.
- Arquivos desconhecidos continuam aceitos e são colocados na categoria **Outros**.
- SVG, PSD, AI, CDR e arquivos semelhantes aparecem como cartões no storyboard. Formatos de imagem compatíveis com o navegador recebem uma prévia visual.
