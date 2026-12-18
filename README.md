# Git Review for Herdr Desktop

Review local Git changes across projects, edit a working file in context and revert one file at a time. The panel supports English and Brazilian Portuguese.

![Git Review with sample projects](preview.png)

## Installation

Tested on macOS with Herdr Desktop 0.1.21. Requires Git, Python 3 and a POSIX shell. Review the files before installing. From this checkout, run the following for a **new installation**.

```sh
home="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
mkdir -p "$home/mods"
mkdir "$home/mods/git-review" &&
  cp mods/git-review/* "$home/mods/git-review/" &&
  herdr-app check "$home/mods/git-review"
```

Open **Git Review** in the command palette. Optionally merge the global shortcut from [keys.json](keys.json) into your existing keys. Keep your other bindings. If the folder already exists, back up your version and close the panel before updating the three runtime files.

## Usage

Select a repository and file. Click a line or press `i` to edit. Use `h j k l` to move, `i` or `a` to insert, Esc for normal mode, `dd` to delete and `u` to undo. Save with `:w`, save and leave with `:wq`, or discard with `:q!`. Save before closing the window. The editor implements a subset of Vim commands for local UTF-8 files up to 1 MiB.

**Revert** (↶) restores a tracked file from HEAD, including staged changes. Confirming a new file removes it from disk and the index. Backups stay in the Git directory under `herdr-review-*` and may contain sensitive content. The mod also checks sibling repositories and open spaces for changes. It does not push changes.

## Português

Revise alterações de vários projetos, edite o arquivo no painel e reverta um arquivo por vez. Use Herdr Desktop, Git, Python 3 e um shell POSIX. Confira os arquivos e execute os comandos de instalação acima para uma instalação nova. Se já tiver o mod, feche o painel e faça uma cópia antes de atualizar. Mescle apenas o atalho de [keys.json](keys.json) na configuração existente.

Abra **Revisão Git** na paleta ou use ⌘⇧G se tiver configurado o atalho. Selecione **PT** no cabeçalho. Clique na linha para editar, use `i` para inserir, Esc para voltar ao modo normal, `dd` para apagar uma linha e `u` para desfazer. Use `:w` para salvar, `:wq` para salvar e sair e `:q!` para descartar. Salve antes de fechar a janela. A edição aceita arquivos locais UTF-8 de até 1 MiB.

**Reverter** (↶) restaura a versão do último commit, inclusive no índice. Para arquivos novos, a confirmação remove o arquivo do disco e do índice. As cópias em `herdr-review-*` no diretório Git podem conter dados sensíveis. O mod consulta também repositórios vizinhos e espaços abertos.

## Checks

```sh
node --test tests/editor.test.cjs
python3 -m unittest discover -s tests
herdr-app check "$PWD/mods/git-review"
```

## Origin

Adapted from the Changes mod shipped with Herdr Desktop. See [RECIPE.md](RECIPE.md) for the interface and implementation details.

## License / Licença

Original contributions to Git Review are licensed under the [MIT License](LICENSE). Code adapted from Herdr remains subject to its original license.

As contribuições originais do Git Review estão sob a [licença MIT](LICENSE). O código adaptado do Herdr continua sujeito à licença de origem.
