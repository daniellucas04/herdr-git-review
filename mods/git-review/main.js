import { View, div } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { shared, setShared, appHome, readTextFile, writeTextFile, spaces, panes, focused, exec, closeOverlay, watchFolder, theme, settings, window, props } from "herdr";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}

// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie):
// the folder watch would see it, and every refresh would start the next one.
const READ = ["--literal-pathspecs", "--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];
const countLines = (text) => text ? text.split("\n").length - Number(text.endsWith("\n")) : 0;
const wideGlyph = /[\p{Ideographic}\p{Emoji_Presentation}\p{Extended_Pictographic}\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\ufe10-\ufe19\ufe30-\ufe6f\uff01-\uff60\uffe0-\uffe6]/gu;

// Keep room for spacing marks and give wide glyphs at least two columns.
function displayColumns(text) {
  let columns = text.length;
  for (const glyph of text.match(wideGlyph) ?? []) {
    if (glyph.length === 1) columns++;
  }
  return columns;
}

// The diff was laid out for 11px text: 20px rows, 7px characters.
const rowHeight = size => Math.ceil(size * 1.5), charWidth = size => size * 0.64;

// Text draws a tab as nothing: pad each to the next 4-column stop.
const untab = (text) => !text.includes("\t") ? text : text.replace(/[^\t]*\t/g, (s) => s.slice(0, -1).padEnd((s.length - 1) - (s.length - 1) % 4 + 4));

// Numbers each diff line once, so a frame only draws the rows on screen.
function diffRows(lines) {
  let old = 0, next = 0;
  return lines.map((line) => {
    const match = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line);
    if (match) { old = +match[1]; next = +match[2]; return { kind: "@", text: line }; }
    const kind = line[0];
    if (kind === "-") return { kind, target: Math.max(1, next), number: old++, text: untab(line.slice(1)) || " " };
    if (kind === "+") return { kind, number: next++, text: untab(line.slice(1)) || " " };
    if (kind === " ") { old++; return { kind, number: next++, text: untab(line.slice(1)) || " " }; }
    return { kind: "", text: line };
  });
}

// Tokenize only visible rows. Bound the element count for minified files.
function tokenize(text) {
  const tokens = /(\/\/.*|\/\*.*?(?:\*\/|$)|#(?!\[).*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(\$\w+)|(\b(?:abstract|as|async|await|break|case|catch|class|const|continue|declare|default|else|enum|export|extends|final|finally|for|foreach|from|function|if|implements|import|interface|let|match|namespace|new|private|protected|public|readonly|return|static|switch|throw|trait|try|use|var|while|yield|void|int|string|bool|array)\b)|(\b(?:true|false|null|\d+(?:\.\d+)?)\b)|(\b\w+(?=\s*\())|(\b[A-Z]\w*)/g;
  const parts = [];
  let pos = 0, m;
  function span(value, color) {
    parts.push([value, color]);
  }
  while (parts.length < 100 && (m = tokens.exec(text))) {
    if (m.index > pos) span(text.slice(pos, m.index), "foreground");
    span(m[0], m[1] ? "dim" : m[2] ? "ansi2" : m[3] ? "ansi6" : m[4] ? "ansi5" : m[5] ? "ansi3" : m[6] ? "ansi4" : "ansi6");
    pos = tokens.lastIndex;
  }
  if (pos < text.length) span(text.slice(pos), "foreground");
  return parts;
}

// Bound syntax caching even when scrolling through a large file.
const recentRows = [];
let nextRow = 0;
function codeLine(text, t, row) {
  const parts = row?.tokens ?? tokenize(text);
  if (row && !row.tokens && text.length < 2048) {
    if (recentRows[nextRow]) recentRows[nextRow].tokens = null;
    recentRows[nextRow] = row;
    nextRow = (nextRow + 1) % 256;
    row.tokens = parts;
  }
  return h_flex().flex_none().children(parts.map(([value, color]) =>
    div().flex_none().text_color(t[color]).child(value)));

}

// Diff rows are display-only. Only lines read from disk enter the saved buffer.
const english = {
  "Revisão Git": "Git Review",
  "Modificados": "Modified",
  "Criados": "Created",
  "Excluídos": "Deleted",
  "Em conflito": "Conflicted",
  "Arquivo completo": "Full file",
  "Mostrar só alterações": "Show changes only",
  "Ver arquivo completo": "Show full file",
  "Aguarde…": "Please wait…",
  "Restaurar HEAD e descartar mudanças locais e do índice?": "Restore HEAD and discard staged and unstaged changes?",
  "Remover o arquivo novo e sua entrada no índice?": "Remove the new file from disk and the index?",
  "Cancelar": "Cancel",
  "Confirmar": "Confirm",
  "Salvar": "Save",
  "Descartar e sair": "Discard and exit",
  "Voltar ao diff": "Back to diff",
  "Editar · i": "Edit · i",
  "Buscando…": "Scanning…",
  "Atualizar projetos": "Refresh projects",
  "Reverter alterações de ": "Revert changes to ",
  "Carregando…": "Loading…",
  "Nenhuma alteração pendente": "No pending changes",
  "Nenhuma pasta": "No folder selected",
  "Exibindo os primeiros 1.000 arquivos alterados": "Showing the first 1,000 changed files",
  "Selecione um arquivo para ver o diff": "Select a file to view its diff",
  "arquivo": "file",
  "arquivos": "files",
  "INSERÇÃO": "INSERT",
  "COMANDO": "COMMAND",
  "Cópia de segurança em ": "Backup saved to ",
  "O arquivo mudou desde a leitura do diff. Confira a versão atualizada e tente novamente.": "The file changed after the diff loaded. Review the updated version and try again.",
  "Não foi possível atualizar os projetos.": "Could not refresh projects.",
  "Não foi possível validar o caminho do arquivo local. Verifique se ele existe e não é um link.": "Could not verify the local path. Check that the file exists and is not a symbolic link.",
  "Falha na leitura. Verifique as permissões, a codificação UTF-8 e o limite de 1 MiB.": "Could not read the file. Check permissions, UTF-8 encoding and the 1 MiB size limit.",
  "O arquivo não existe mais.": "The file no longer exists.",
  "Arquivos binários não podem ser editados como texto.": "Binary files cannot be edited as text.",
  "Não foi possível exibir o editor.": "Could not display the editor.",
  "Arquivo salvo": "File saved",
  "Falha ao salvar. O arquivo pode ter mudado no disco. A edição continua aberta.": "Save failed. The file may have changed on disk. Your draft is still open.",
  "Alterações pendentes. Use :w para salvar ou :q! para descartar.": "Unsaved changes. Use :w to save or :q! to discard.",
  "Comando desconhecido": "Unknown command",
  "Não foi possível preparar a reversão. Confira o arquivo e possíveis conflitos.": "Could not prepare to revert. Check the file for conflicts.",
  "Reversão interrompida. Confira se o arquivo ou o índice mudou e tente novamente.": "Revert stopped. Check whether the file or index changed and try again.",
  "Pasta fora de um repositório Git": "This folder is outside a Git repository",
  "Não foi possível listar as alterações do Git.": "Could not list Git changes.",
  "Não foi possível exibir o diff. Verifique o tamanho e as permissões do arquivo.": "Could not display the diff. Check file size and permissions.",
  "Não foi possível exibir o arquivo. Verifique o formato, o tamanho e as permissões.": "Could not display the file. Check its format, size and permissions.",
  "Arquivo binário": "Binary file",
  "Arquivo vazio": "Empty file",
  "Arquivo binário alterado": "Binary file changed",
  "Sem diferenças de texto": "No text differences"
};

class ReviewError extends Error {}

class ReviewBuffer {
  constructor(original, rows, line) {
    this.original = original;
    this.eol = original.includes("\r\n") ? "\r\n" : "\n";
    this.final = original.endsWith("\n");
    const text = this.final ? original.slice(0, -1) : original;
    this.lines = text.split("\n").map((raw, i, all) => ({
      raw: (this.final || i < all.length - 1) ? raw.replace(/\r$/, "") : raw,
      kind: " ", before: [], eol: raw.endsWith("\r") ? "\r\n" : "\n"
    }));
    this.tail = [];
    for (const row of rows) {
      if (row.kind === "-") (this.lines[row.target - 1]?.before || this.tail).push(row);
      if (row.kind !== "+" && row.kind !== " ") continue;
      const item = this.lines[row.number - 1];
      if (!item || (untab(item.raw) || " ") !== row.text.replace(/\r$/, "") && !(item.raw === "" && row.text === "\r")) throw new ReviewError("O arquivo mudou desde a leitura do diff. Confira a versão atualizada e tente novamente.");
      item.kind = row.kind;
    }
    this.at = line - 1;
    this.col = 0;
    this.prefix = "";
    this.history = [];
    this.rebuild = true;
    this.clamp();
  }

  serialize() {
    return this.lines.map((l,i) => l.raw + (i < this.lines.length-1 || this.final ? l.eol : "")).join("");
  }

  displayLine(l, i) {
    const text = untab(l.raw) || " ";
    return {number: i + 1, kind: l.kind, text, width: displayColumns(text)};
  }

  rows() {
    const out = [];
    this.lines.forEach((l,i) => {
      for (const old of l.before) out.push({...old, target:i+1});
      l.index = out.length;
      const row = l.display ?? this.displayLine(l, i);
      row.number = i + 1;
      l.display = row;
      out.push(row);
    });
    return this.tail.length ? out.concat(this.tail) : out;
  }

  clamp() {
    this.at = Math.max(0, Math.min(this.lines.length-1, this.at));
    this.col = Math.max(0, Math.min(this.col, [...this.lines[this.at].raw].length - (this.insert ? 0 : 1)));
  }

  checkpoint() {
    this.history.push({changes: [], tail:this.tail, at:this.at, col:this.col, final:this.final});
    if (this.history.length > 40) this.history.shift();
  }

  // One inverse operation per changed region, grouped by Vim insert session.
  replace(at, count, ...items) {
    const changes = this.history[this.history.length - 1].changes;
    const last = changes[changes.length - 1];
    for (const item of items) item.display = null;
    if (count === 1 && items.length === 1) {
      if (!last || last.at !== at || last.count !== 1)
        changes.push({at, count:1, old:[this.lines[at]]});
      this.lines[at] = items[0];
      return;
    }
    const old = this.lines.splice(at, count, ...items);
    changes.push({at, count:items.length, old});
  }

  press(k) {
    const l = this.lines[this.at], chars = [...l.raw];
    if (k === "escape") {
      if (this.insert) this.col--;
      this.insert = false;
      this.prefix = "";
    } else if (this.prefix.startsWith(":")) {
      const cmd = this.prefix;
      if (k === "enter") { this.prefix = ""; return cmd; }
      if (k === "backspace") this.prefix = cmd.slice(0,-1);
      else if (k.length === 1) this.prefix += k;
    } else if (this.insert) {
      if (["left","right","up","down"].includes(k)) {
        this.at += Number(k === "down") - Number(k === "up");
        this.col += Number(k === "right") - Number(k === "left");
        this.clamp();
        return;
      }
      if (k === "enter") {
        this.replace(this.at++, 1, {...l, raw:chars.slice(0,this.col).join(""), kind:"+", eol:this.eol},
          {raw:chars.slice(this.col).join(""), kind:"+", before:[], eol:l.eol});
        this.col = 0;
      } else if (k === "backspace" && !this.col && this.at) {
        const prev = this.lines[--this.at];
        this.col = [...prev.raw].length;
        this.replace(this.at, 2, {...prev, kind:"+", raw:prev.raw+l.raw, eol:l.eol, before:prev.before.concat(l.before)});
      } else {
        if (k === "backspace" && this.col) chars.splice(--this.col,1);
        else if ([...k].length === 1 || k === "tab") chars.splice(this.col++,0,k === "tab" ? "\t" : k);
        else return;
        this.replace(this.at, 1, {...l, raw:chars.join(""), kind:"+"});
        this.changedLine = this.at;
        this.dirty = true;
        this.clamp();
        return;
      }
      this.rebuild = this.dirty = true;
    } else {
      const prev = this.prefix;
      this.prefix = "";
      if (k === "d" && prev === "d") {
        this.checkpoint();
        const before = l.before.slice();
        if (l.kind !== "+") before.push({kind:"-",number:this.at+1,text:untab(l.raw)});
        this.replace(this.at,1);
        if (!this.lines.length) {
          this.replace(0,0,{kind:" ",raw:"",before:[],eol:this.eol});
          this.final = false;
        }
        const next = this.lines[this.at];
        if (next) this.replace(this.at,1,{...next,before:before.concat(next.before)});
        else this.tail = before.concat(this.tail);
        this.col = 0;
        this.rebuild = this.dirty = true;
      } else if (k === "d" || k === ":") this.prefix = k;
      else if (k === "u" && this.history.length) {
        const {changes, ...cursor} = this.history.pop();
        for (let i = changes.length - 1; i >= 0; i--) {
          const {at, count, old} = changes[i];
          this.lines.splice(at, count, ...old);
        }
        Object.assign(this,cursor);
        this.dirty = this.serialize() !== this.original;
        this.rebuild = true;
      } else if (k === "i" || k === "a") {
        this.checkpoint();
        this.insert = true;
        if (k === "a") this.col++;
      } else if (k === "j" || k === "down") this.at++;
      else if (k === "k" || k === "up") this.at--;
      else if (k === "h" || k === "left") this.col--;
      else if (k === "l" || k === "right") this.col++;
      else if (k === "0") this.col = 0;
      else if (k === "$") this.col = chars.length;
    }
    this.clamp();
  }
}

export default class Changes extends View {
  init(_props, cx) {
    this.listScroll = VirtualListScrollHandle.new();
    this.lang = shared("git-review.language") === "en" ? "en" : "pt";
    this.collapsedGroups = new Set();
    this.origin = location(); this.project = this.origin; this.projects = [];
    this.files = []; this.rows = []; this.longest = 0; this.gutterChars = 4; this.handle = cx.focus_handle();
    this.handle.focus();
    this.refresh(cx);
    this.discover(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  discover(cx) {
    if (this.scanning) return;
    this.scanning = true;
    const { cwd, on } = this.origin;
    cx.spawn(async cx => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
        const root = top.code === 0 ? top.stdout.trimEnd() : null;
        const candidates = new Set(spaces().filter(s => (s.machine ?? null) === (on ?? null)).map(s => s.folder));
        if (root) {
          const listing = await exec("sh", ["-c", "for d in */.git; do [ -e \"$d\" ] && printf '%s\\0' \"$PWD/${d%/.git}\"; done"], { cwd: root.slice(0, root.lastIndexOf("/")) || "/", on });
          for (const dir of listing.stdout.split("\0")) if (dir) candidates.add(dir);
        }
        const found = new Set([root, this.root].filter(Boolean));
        for (const dir of candidates) {
          if (!dir || found.has(dir)) continue;
          try {
            const git = args => exec("git", [...READ, ...args], { cwd: dir, on });
            const repo = await git(["rev-parse", "--show-toplevel"]);
            const path = repo.stdout.trimEnd();
            if (repo.code || !path || found.has(path)) continue;
            const status = await git(["status", "--porcelain", "-z", "--untracked-files=normal"]);
            if (!status.code && status.stdout) found.add(path);
          } catch { continue; }
        }
        if (this.root) found.add(this.root);
        this.projects = [...found];
      } catch {
        this.note = "Não foi possível atualizar os projetos.";
      } finally {
        this.scanning = false;
        cx.notify();
      }
    });
  }

  actionButton(id, label, color, fn) {
    return div().id(id).flex_none().px(8).py(3).rounded(5).text_size(12).text_color(color)
      .cursor_pointer().hover(e => e.bg(theme().hover))
      .on_click((_e, cx) => { cx.stop_propagation(); if (!this.busy) fn(cx); }).child(label);
  }

  perform(cx, work, message) {
    if (this.busy) return;
    this.busy = true;
    this.note = null;
    cx.notify();
    cx.spawn(async cx => {
      try { await work(cx); }
      catch (error) { this.note = error instanceof ReviewError ? error.message : message; this.pending = null; }
      finally {
        this.busy = false;
        if (!this.pending) this.refresh(cx, true);
        cx.notify();
      }
    });
  }

  async fileAction(...args) {
    const result = await exec("python3", [appHome() + "/mods/git-review/file_action.py", ...args], { cwd: this.root });
    if (result.code !== 0) throw new Error("file action");
    return result.stdout.trim();
  }

  canEdit() {
    return !this.on && !this.loading && !this.pending && !this.busy && (!!this.buffer ||
      this.files.some(f => f.path === this.open && f.status !== "D" && !f.binary));
  }

  edit(cx, line = this.rows.find(r => r.kind === "+")?.number || 1, firstKey) {
    if (this.buffer) {
      this.buffer.at = line - 1;
      this.buffer.col = 0;
      this.buffer.prefix = "";
      this.handle.focus();
      this.paint(cx, true);
      return;
    }
    if (!this.canEdit()) return;
    const path = this.open, target = this.root + "/" + path;
    this.handle.focus();
    this.perform(cx, async task => {
      try {
        await this.fileAction("edit", path);
      } catch {
        throw new ReviewError("Não foi possível validar o caminho do arquivo local. Verifique se ele existe e não é um link.");
      }
      let original;
      try {
        original = await readTextFile(target);
      } catch {
        throw new ReviewError("Falha na leitura. Verifique as permissões, a codificação UTF-8 e o limite de 1 MiB.");
      }
      if (original === null) throw new ReviewError("O arquivo não existe mais.");
      if (original.includes("\0")) throw new ReviewError("Arquivos binários não podem ser editados como texto.");
      const b = new ReviewBuffer(original, this.rows, line);
      if (firstKey) b.press(firstKey);
      this.buffer = b;
      this.paint(task, true);
    }, "Não foi possível exibir o editor.");
  }

  paint(cx, center = false) {
    const b = this.buffer;
    b.clamp();
    if (b.rebuild) {
      this.rows = b.rows();
      this.longest = this.rows.reduce((n, row) => Math.max(n, row.width ?? displayColumns(row.text)), 0);
      this.gutterChars = Math.max(4, String(b.lines.length).length);
      b.rebuild = false;
    } else if (b.changedLine !== undefined) {
      const line = b.lines[b.changedLine];
      const row = b.displayLine(line, b.changedLine);
      this.rows[line.index] = line.display = row;
      // Keep the horizontal extent stable until the next structural change.
      this.longest = Math.max(this.longest, row.width);
    }
    b.changedLine = undefined;
    const i = b.lines[b.at].index;
    const h = rowHeight(settings().font_size), scroll = this.listScroll;
    const y = scroll.offset().y;
    if (center || i*h < y || (i+1)*h > y + scroll.viewport_size().height)
      scroll.scroll_to_item(i, "center");
    cx.notify();
  }

  finish(cx, save, quit) {
    const b = this.buffer;
    if (!b || this.busy) return;
    const path = this.open, target = this.root + "/" + path;
    this.perform(cx, async () => {
      if (save && b.dirty) {
        const text = b.serialize();
        await this.fileAction("edit", path);
        await writeTextFile(target, text, b.original);
        b.original = text;
        b.dirty = false;
      }
      if (quit) this.buffer = null;
      else this.note = "Arquivo salvo";
    }, "Falha ao salvar. O arquivo pode ter mudado no disco. A edição continua aberta.");
  }

  vimKey(e, cx) {
    const b = this.buffer;
    if (this.busy && e.key === "escape") { cx.stop_propagation(); return; }
    if (this.busy || this.pending || e.modifiers.platform || e.modifiers.control) return;
    const key = e.key === "escape" || e.key === "enter" || e.key === "backspace" || e.key === "tab"
      ? e.key : e.key_char || (e.key === "space" ? " " : e.modifiers.shift ? e.key.toUpperCase() : e.key);
    if (!b && !["j","k","i","a","d","h","l"].includes(key)) return;
    cx.stop_propagation();
    if (!b) return this.edit(cx, undefined, key);
    this.note = null;
    const cmd = b.press(key);
    if (cmd === ":q" && b.dirty) this.note = "Alterações pendentes. Use :w para salvar ou :q! para descartar.";
    else if ([":w",":q",":wq",":q!"].includes(cmd)) return this.finish(cx, cmd.includes("w"), cmd !== ":w");
    else if (cmd) this.note = "Comando desconhecido";
    this.paint(cx);
  }

  prepare(cx, path) {
    if (this.buffer || this.pending || this.loading) return;
    this.perform(cx, async () => {
      this.pending = { path, ...JSON.parse(await this.fileAction("prepare", path)) };
    }, "Não foi possível preparar a reversão. Confira o arquivo e possíveis conflitos.");
  }

  restore(cx) {
    const { path, token } = this.pending;
    this.perform(cx, async () => {
      const backup = await this.fileAction("restore", path, token);
      this.pending = null;
      this.note = { backup };
    }, "Reversão interrompida. Confira se o arquivo ou o índice mudou e tente novamente.");
  }

  tr(text) {
    return text && this.lang === "en" ? english[text] ?? text : text;
  }

  mode(t) {
    if (this.buffer.prefix.startsWith(":")) return [this.tr("COMANDO"), "#F5BC51"];
    if (this.buffer.insert) return [this.tr("INSERÇÃO"), "#51D697"];
    return ["NORMAL", "#72B6FF"];
  }

  languageSwitch(t) {
    return h_flex().gap(2).items_center().children(["pt", "en"].map(lang =>
      div().id("lang-" + lang).px(7).py(3).rounded(5).text_size(11).cursor_pointer()
        .tooltip(lang === "pt" ? "Português" : "English")
        .bg(this.lang === lang ? t.selected : t.raised)
        .text_color(this.lang === lang ? t.accent : t.muted)
        .on_click((_e, cx) => {
          this.lang = lang;
          setShared("git-review.language", lang);
          this.handle.focus();
          cx.notify();
        }).child(lang.toUpperCase())));
  }

  controls(t) {
    const bar = h_flex().h(36).flex_none().px(10).gap(6).items_center().border_b(1).border_color(t.border);
    if (this.busy) return bar.child(this.tr("Aguarde…"));
    if (this.pending) {
      const prompt = this.pending.tracked ? this.tr("Restaurar HEAD e descartar mudanças locais e do índice?") : this.tr("Remover o arquivo novo e sua entrada no índice?");
      return bar.child(div().flex_1().truncate().child(this.pending.path)).child(div().text_size(12).child(prompt))
        .child(this.actionButton("cancel-revert", this.tr("Cancelar"), t.foreground, cx => { this.pending = null; cx.notify(); }))
        .child(this.actionButton("confirm-revert", this.tr("Confirmar"), t.ansi1, cx => this.restore(cx)));
    }
    if (this.buffer) {
      const b = this.buffer;
      const [label, color] = this.mode(t);
      return bar.child(div().bg(color).rounded(5).px(8).py(3).font_semibold().text_size(11).text_color("#101820").child(label + (b.dirty ? " *" : "")))
        .child(div().child(b.prefix || (b.at+1) + "," + (b.col+1)))
        .child(div().flex_1().truncate().child(this.open))
        .child(this.actionButton("write", this.tr("Salvar"), t.ansi2, cx => this.finish(cx,true,false)))
        .child(this.actionButton("leave", b.dirty ? this.tr("Descartar e sair") : this.tr("Voltar ao diff"), t.muted, cx => this.finish(cx,false,true)));
    }
    bar.child(div().flex_1().truncate().child(this.open || ""));
    return bar.when(this.canEdit(), e =>
      e.child(this.actionButton("edit-file", this.tr("Editar · i"), t.accent, cx => this.edit(cx))));
  }

  projectTabs(t) {
    return h_flex().h(50).flex_none().px(14).gap(14).items_center().border_b(1).border_color(t.border)
      .child(div().id("rescan").flex_none().text_size(12).cursor_pointer().text_color(t.muted)
        .hover(e => e.text_color(t.accent))
        .on_click((_e, cx) => { this.discover(cx); cx.notify(); })
        .child(this.scanning ? this.tr("Buscando…") : this.tr("Atualizar projetos")))
      .child(div().w(1).h(20).flex_none().bg(t.border))
      .child(div().id("project-tabs").flex_1().min_w(0).h(48).overflow_x_scroll()
        .child(h_flex().h(48).items_center().gap(8).children(this.projects.map(path => {
          const name = path.split("/").pop();
          const active = path === (this.root || this.project.cwd);
          return div().id("project-" + path).flex_none().rounded(6).px(12).h(30).flex().items_center().border_1().border_color(active ? t.accent : t.border)
            .bg(active ? t.selected : t.raised).text_color(active ? t.accent : t.foreground)
            .cursor_pointer().hover(e => e.bg(t.hover))
            .on_click((_e, cx) => {
              if (active || this.buffer || this.pending || this.busy) return;
              this.project = { cwd: path, on: this.origin.on };
              this.refresh(cx);
              cx.notify();
            }).child(this.projects.filter(p => p.endsWith("/" + name)).length > 1 ? path : name);
        }))));
  }

  refreshIfDue(cx) {
    if (this.buffer || this.busy || this.pending) return;
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  // One visit to a folder: results from an earlier visit to the same folder are stale too.
  current(context) {
    return this.context === context && JSON.stringify(this.project) === context.key;
  }

  refresh(cx, force = false) {
    if (this.buffer || this.busy || this.pending) return;
    const { cwd, on } = this.project, next = JSON.stringify(this.project);
    const visiting = next !== this.context?.key;
    if (visiting) {
      this.context?.watch?.pending?.cancel();

      this.context = { key: next, on, dirtyAt: 0 }; this.root = null; this.files = []; this.open = null;
      this.setLines([]); this.error = null; this.note = null; this.closed = false; this.limited = false;
      this.loading = false;
    }
    // A load left behind in another folder (a slow git, a read that never ends) must not hold this one.
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (force || (context.catchUp && !context.dirtyAt)) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: force || visiting || context.catchUp,
      allowInactive: force || visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
        if (!this.current(context)) return;
        if (top.code !== 0) { this.root = null; this.files = []; this.setLines([]); this.open = null; this.error = "Pasta fora de um repositório Git"; return; }
        const root = top.stdout.trim(), git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
        this.watch(root, context, cx);
        const scan = await repoStatus(root, on, request, cx, () => this.context === context);
        if (!scan || !this.current(context)) return;
        const { status, started, pollAt, watchAt } = scan;
        context.lastStatus = started;
        context.pollAt = pollAt;
        context.watchAt = watchAt;
        // A failed scan still answers the edit that asked for it: retrying at once would spin.
        if (context.dirtyAt <= started) context.dirtyAt = 0;
        if (scan.error) throw scan.error;
        if (status.code !== 0) throw new Error(status.stderr);
        if (request.urgent && request.after > started) context.catchUp = true;
        const entries = status.stdout.split("\0").filter(Boolean), shown = entries.slice(0, 1000);
        const tracked = shown.some(entry => !entry.startsWith("??"));
        const hasHead = tracked && (await git(["rev-parse", "--verify", "HEAD"])).code === 0;
        const stats = {};
        const results = !tracked ? [] : hasHead ? [await git(["diff", "HEAD", "--numstat", "-z", "--no-renames"])] : [await git(["diff", "--cached", "--numstat", "-z", "--no-renames"]), await git(["diff", "--numstat", "-z", "--no-renames"])];
        for (const result of results) {
          if (result.code !== 0) throw new Error(result.stderr);
          for (const entry of result.stdout.split("\0")) {
            const [a, d, ...parts] = entry.split("\t");
            if (!parts.length) continue;
            const path = parts.join("\t"), old = stats[path] ?? { add: 0, del: 0 };
            stats[path] = { add: old.add + (Number(a) || 0), del: old.del + (Number(d) || 0), binary: a === "-" };
          }
        }
        const files = [];
        for (const entry of shown) {
          const xy = entry.slice(0, 2), path = entry.slice(3), fresh = xy === "??";
          const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
          const s = conflict ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M";
          const stat = stats[path] ?? { add: 0, del: 0 };
          files.push({ path, status: s, fresh, ...stat });
        }
        if (!this.current(context)) return;
        this.root = root; this.on = on; this.hasHead = hasHead; this.files = files; this.limited = entries.length > 1000; this.error = null;
        if (this.open && !files.some((f) => f.path === this.open)) { this.open = null; this.setLines([]); }
        // The first file's diff shows until you pick another.
        if (!this.open && !this.closed && files.length) this.open = files[0].path;
        if (this.open) {
          try { await this.load(this.open, context); }
          catch { if (!this.buffer && this.current(context)) this.setLines(["Não foi possível exibir o diff. Verifique o tamanho e as permissões do arquivo."]); }
        }
      } catch (e) { if (this.current(context)) this.error = "Não foi possível listar as alterações do Git."; }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  async load(path, context) {
    const file = this.files.find((f) => f.path === path), root = this.root, on = this.on;
    if (!file) return;
    const full = !!this.full;
    let lines;
    if (file.fresh || (!this.hasHead && file.status === "A")) {
      const preview = await exec("git", [...READ, "diff", "--no-index", "--no-ext-diff", "--no-textconv", "--no-color", "--", "/dev/null", path], { cwd: root, on });
      const text = preview.code > 1 ? null : preview.stdout;
      if (text === null) lines = ["Não foi possível exibir o arquivo. Verifique o formato, o tamanho e as permissões."];
      else {
        const all = text.replace(/\n$/, "").split("\n"), first = all.findIndex(l => l.startsWith("@@"));
        lines = first < 0 ? [text.includes("Binary files") ? "Arquivo binário" : "Arquivo vazio"] : all.slice(first);
        file.add = lines.filter(l => l.startsWith("+")).length;
      }
    } else {
      const r = await exec("git", [...READ, "diff", full ? "-U100000000" : "-U15", ...(this.hasHead ? ["HEAD"] : []), "--no-ext-diff", "--no-textconv", "--no-color", "--", path], { cwd: root, on });
      if (r.code !== 0) throw new Error(r.stderr);
      const all = r.stdout.replace(/\n$/, "").split("\n"), first = all.findIndex((l) => l.startsWith("@@"));
      lines = first < 0 ? [file.binary ? "Arquivo binário alterado" : "Sem diferenças de texto"] : all.slice(first);
    }
    if (!this.buffer && this.current(context) && this.open === path && full === !!this.full) this.setLines(lines);
  }

  setLines(lines) {
    this.rows = diffRows(lines);
    this.longest = 0;
    this.gutterChars = 4;
    for (const row of this.rows) {
      this.longest = Math.max(this.longest, displayColumns(row.text));
      this.gutterChars = Math.max(this.gutterChars, String(row.number ?? "").length);
    }
  }

  toggleContext(cx) {
    if (this.buffer || this.busy || this.pending) return;
    this.full = !this.full;
    const path = this.open;
    if (!path) return cx.notify();
    this.open = null;
    this.pick(path, cx);
  }

  pick(path, cx) {
    if (this.buffer || this.busy || this.pending) return;
    this.open = this.open === path ? null : path; this.setLines([]); this.note = null;
    this.closed = !this.open;
    const context = this.context;
    if (this.open) cx.spawn(async (cx) => {
      try { await this.load(path, context); }
      catch (e) { if (this.current(context) && this.open === path) this.note = "Não foi possível exibir o diff. Verifique o tamanho e as permissões do arquivo."; }
      cx.notify();
    });
    cx.notify();
  }

  gutter(size) { return Math.ceil(this.gutterChars * charWidth(size)) + 2; }

  diffRow(row, t, size, editable) { let { kind, number, text } = row;
    if (kind === "") text = this.tr(text);
    const height = rowHeight(size);
    if (kind === "@") return div().w_full().px(12).h(height).flex_none().truncate().bg(t.raised).text_color(t.dim).child(text);
    const b = this.buffer;
    const active = b && kind !== "-" && number === b.at + 1;
    let content;
    if (active) {
      const chars = [...b.lines[b.at].raw];
      const left = untab(chars.slice(0,b.col).join(""));
      const right = untab(chars.slice(b.col).join(""));
      const glyph = [...right][0] || " ";
      content = h_flex().flex_none().child(codeLine(left,t))
        .child(div().bg(this.mode(t)[1]).text_color("#101820").child(glyph))
        .child(codeLine(right.slice(glyph.length),t));
    }
    return h_flex().w_full().h(height).flex_none().gap(10).when(kind === "+", (e) => e.bg(t.ansi2 + "18")).when(kind === "-", (e) => e.bg(t.ansi1 + "18"))
      .when(!!active, e => e.bg(t.selected))
      .when(editable && number !== undefined, e => e.cursor_pointer())
      .child(div().w(this.gutter(size)).flex_none().text_right().text_color(t.dim).child(number === undefined ? "" : String(number)))
      .child(content || codeLine(text, t, kind ? row : null));
  }

  fileList(items, t) {
    const virtual = !!this.buffer && items.length > 16;
    const renderItem = f => {
        if (f.label) {
          return h_flex().id("group-" + f.groupId).h(28).flex_none().px(8).gap(8).items_center()
            .rounded(6).cursor_pointer().hover(e => e.bg(t.hover))
            .when(!virtual, el => el.on_click((_e, cx) => this.toggleGroup(f.groupId, cx)))
            .child(div().w(14).text_color(f.color).child(f.collapsed ? "▸" : "▾"))
            .child(div().text_size(12).font_semibold().text_color(f.color).child(f.label))
            .child(div().text_size(11).text_color(t.muted).child(String(f.count)))
            .child(div().flex_1().h(1).bg(t.border));
        }
        const parts = f.path.split("/"), name = parts.pop();
        return h_flex().id(`change-${f.path}`).h(28).flex_none().px(8).gap(8).items_center().rounded(7).when(!virtual, el => el.cursor_pointer()).when(this.open === f.path, (e) => e.bg(t.selected)).hover((s) => s.bg(t.hover)).when(!virtual, el => el.on_click((_e, cx) => this.pick(f.path, cx)))
          .child(div().w(14).text_size(11).text_color(f.status === "A" ? t.ansi2 : f.status === "D" ? t.ansi1 : f.status === "U" ? t.ansi1 : t.blocked).child(f.status))
          .child(h_flex().flex_1().min_w(0).child(div().text_color(t.dim).truncate().child(parts.length ? parts.join("/") + "/" : "")).child(div().max_w(260).truncate().child(name)))
          .when(f.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`))).when(f.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)))
          .when(!this.buffer && !this.on && !this.pending && !this.busy && f.status !== "U", e =>
            e.child(this.actionButton("revert-" + f.path, "↶", t.ansi1, cx => this.prepare(cx, f.path)).text_size(18).tooltip(this.tr("Reverter alterações de ") + f.path)));
    };
    if (virtual) {
      return div().absolute().inset_0().p(6)
        .child(v_virtual_list("edit-files", items.length, 28,
          i => items[i].groupId ?? "file:" + items[i].path,
          range => items.slice(range.start, range.end).map(renderItem))
          .on_item_click((key, cx) => {
            if (items.some(item => item.groupId === key)) this.toggleGroup(key, cx);
          }).size_full())
        .child(Scrollbar.vertical("edit-files").absolute().inset_0());
    }
    return div().absolute().inset_0()
      .child(v_flex().id("changes-list").absolute().inset_0().overflow_y_scroll().p(6)
        .children(items.map(renderItem)).when(!this.files.length, (e) => e.child(div().p(8).text_color(t.dim).child(this.tr(this.error) || (this.loading ? this.tr("Carregando…") : this.root ? this.tr("Nenhuma alteração pendente") : this.tr("Nenhuma pasta"))))))
      .child(Scrollbar.vertical("changes-list").absolute().inset_0());
  }

  fileSummary(t) {
    const cached = this.summary;
    const palette = [t.accent,t.ansi1,t.ansi2,t.blocked,this.lang].join("|");
    if (this.buffer && cached?.files === this.files && cached.palette === palette) return cached;
    const add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);

    const groups = [
      [this.tr("Modificados"), "M", t.accent],
      [this.tr("Criados"), "A", t.ansi2],
      [this.tr("Excluídos"), "D", t.ansi1],
      [this.tr("Em conflito"), "U", t.blocked],
    ];
    const items = [];
    for (const [label, status, color] of groups) {
      const files = this.files.filter(file => file.status === status);
      if (!files.length) continue;
      const groupId = JSON.stringify([this.root, status]);
      const collapsed = this.collapsedGroups.has(groupId);
      items.push({ label, color, count: files.length, groupId, collapsed });
      if (!collapsed) items.push(...files);
    }
    return this.summary = { files:this.files, palette, items, add, del };
  }

  toggleGroup(id, cx) {
    if (this.collapsedGroups.has(id)) this.collapsedGroups.delete(id);
    else this.collapsedGroups.add(id);
    this.summary = null;
    cx.notify();
  }

  render(cx) {
    this.refreshIfDue(cx);
    const t = theme(), size = settings().font_size;
    const {items, add, del} = this.fileSummary(t);
    const editable = this.canEdit();
    const bare = props()?.bare === true;
    return v_flex().id("changes").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_mouse_down("left", (_e, cx) => {
        cx.stop_propagation();
        this.handle.focus();
      })
      .on_key_down((e, cx) => {
        if (this.buffer || e.key !== "escape") return this.vimKey(e,cx);
        if (e.key === "escape") { cx.stop_propagation(); if (!this.busy && !this.pending) closeOverlay(props().overlay); }
      })
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .child((bare ? div().font_medium() : div().font_semibold()).child(this.tr("Revisão Git")))
        .child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(this.files.length + " " + this.tr(this.files.length === 1 ? "arquivo" : "arquivos")))
        .child(this.languageSwitch(t))
        .child(div().id("context-mode").rounded(5).px(10).py(4).bg(t.raised).text_color(t.accent)
          .cursor_pointer().hover(e => e.bg(t.hover)).on_click((_e, cx) => this.toggleContext(cx))
          .child(this.buffer ? this.tr("Arquivo completo") : this.full ? this.tr("Mostrar só alterações") : this.tr("Ver arquivo completo")))
        .child(div().flex_1()).child(div().text_size(11).text_color(t.ansi2).child(`+${add}`)).child(div().text_size(11).text_color(t.ansi1).child(`−${del}`)))
      .child(this.projectTabs(t))
      .child(div().flex_1().flex_grow(0.75).min_h(44).max_h(Math.max(44, items.length * 28 + 12)).relative().border_b(1).border_color(t.border)
        .child(this.fileList(items, t)))
      .when(this.limited, el => el.child(div().px(12).py(4).text_size(11).text_color(t.dim).child(this.tr("Exibindo os primeiros 1.000 arquivos alterados"))))
      .when(!!this.open || !!this.pending || !!this.busy, e => e.child(this.controls(t)))
      .child(div().flex_1().min_h(0).relative().font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
        .child(div().id("changes-diff-x").size_full().overflow_x_scrollbar()
          .child(div().w_full().min_w(Math.max(300, this.longest * charWidth(size) + this.gutter(size) + 20)).h_full().child(v_virtual_list("changes-diff", this.rows.length, rowHeight(size), (i) => String(i),
            (range) => this.rows.slice(range.start, range.end).map(row => this.diffRow(row, t, size, editable)))
            .on_item_click((key, cx) => {
              const row = this.rows[Number(key)];
              const line = row?.target ?? row?.number;
              if (line && this.canEdit()) this.edit(cx, line);
            })
            .track_scroll(this.listScroll).size_full())))
        .child(Scrollbar.vertical("changes-diff").viewport_from_layout().absolute().inset_0())
        .when(!this.open && this.files.length > 0, (e) => e.child(div().absolute().top(6).px(12).text_size(11).text_color(t.dim).child(this.tr("Selecione um arquivo para ver o diff")))))
      .when(Boolean(this.note), (e) => e.child(div().px(10).pb(8).text_size(11).text_color(t.ansi1).child(this.note?.backup ? this.tr("Cópia de segurança em ") + this.note.backup : this.tr(this.note))))
      ;
  }
}
