import { lazy, Suspense, useEffect, useId, useMemo, useRef, useState, type RefObject } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { listFiles, readImage, readText } from "../../api";
import { jumpTo } from "../file-state";
import { decode, pathKey, resolveNote, resolvePath } from "./paths";
import { frontmatter, remarkObsidian, slug, toggleTask } from "./remark-obsidian";
import CodeBlock from "./code-block";

const MermaidBlock = lazy(() => import("./mermaid-block"));
type MathPlugins = typeof import("./math");
interface NoteProps {
  text: string;
  folder: string;
  path: string;
  files: string[];
  ancestors: string[];
  onChange?: (text: string) => void;
  section?: string;
}

function jumpHeading(container: HTMLElement | null, heading: string) {
  if (!container) return;
  const target = container.querySelector<HTMLElement>(`[id="${CSS.escape(decode(heading))}"]`)
    ?? Array.from(container.querySelectorAll<HTMLElement>("[data-md-heading]")).find((node) => slug(node.textContent ?? "") === slug(decode(heading)));
  if (target) {
    let parent = target.parentElement;
    while (parent && parent !== container) { if (parent instanceof HTMLDetailsElement) parent.open = true; parent = parent.parentElement; }
    target.scrollIntoView({ block: "start" });
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }
}

function LocalImage({ folder, path, target, alt, title }: { folder: string; path: string; target: string; alt?: string; title?: string }) {
  const [loaded, setLoaded] = useState<{ target: string; src?: string; error?: string } | null>(null);
  const wiki = target.startsWith("#wmux-image-");
  const name = decode(wiki ? target.slice("#wmux-image-".length) : target).split("#")[0];
  const external = /^https?:\/\//i.test(name);
  useEffect(() => {
    if (external) return;
    let live = true;
    const absolute = resolvePath(path.replace(/[\\/][^\\/]*$/, ""), name);
    readImage(folder, absolute).then((src) => { if (live) setLoaded({ target, src, error: src ? undefined : "Image unavailable" }); })
      .catch((error) => { if (live) setLoaded({ target, error: String(error) }); });
    return () => { live = false; };
  }, [folder, path, name, target, external]);
  if (external) return <img src={name} alt={alt ?? ""} title={title} loading="lazy" />;
  if (loaded?.target !== target) return <span className="md-resource-status" role="status">Loading image: {alt || name}</span>;
  if (loaded.error) return <span className="md-resource-status md-missing" role="status">{alt || name}: {loaded.error}</span>;
  return <img src={loaded.src} alt={alt ?? name} title={title} loading="lazy" />;
}

function NoteEmbed({ target, context }: { target: string; context: NoteProps }) {
  const found = resolveNote(context.folder, context.path, target, context.files);
  const path = found?.path;
  const cycle = path && context.ancestors.some((ancestor) => pathKey(ancestor) === pathKey(path));
  const limit = context.ancestors.length > 2;
  const [loaded, setLoaded] = useState<{ path: string; text?: string; error?: string } | null>(null);
  useEffect(() => {
    if (!path || cycle || limit) return;
    let live = true;
    readText(context.folder, path).then((text) => { if (live) setLoaded({ path, text: text.replace(/\r\n/g, "\n") }); })
      .catch((error) => { if (live) setLoaded({ path, error: String(error) }); });
    return () => { live = false; };
  }, [context.folder, path, cycle, limit]);
  const reason = !found ? "Note not found" : cycle ? "Circular embed" : limit ? "Embed depth limit (2)" : loaded?.path === path ? loaded?.error : undefined;
  return <section className="md-embed" aria-label={`Embedded note: ${target}`}>
    <div className="md-embed-title">{target}</div>
    {reason ? <p className="md-resource-status">{reason}</p> : loaded?.path !== path || loaded?.text === undefined
      ? <p className="md-resource-status" role="status">Loading note…</p>
      : <NoteBody {...context} text={loaded.text} path={path!} section={found!.heading} ancestors={[...context.ancestors, path!]} onChange={undefined} />}
  </section>;
}

function NoteBody(props: NoteProps) {
  const { text, folder, path, files, onChange, section } = props;
  const current = useRef(props);
  current.current = props;
  const container = useRef<HTMLDivElement>(null);
  const prefix = `md-${useId().replace(/[^\w-]/g, "")}-`;
  const parsed = useMemo(() => frontmatter(text), [text]);
  const [math, setMath] = useState<MathPlugins | null>(null);
  const [mathError, setMathError] = useState(false);
  const hasMath = useMemo(() => /\$[^\n$]+\$|\$\$[\s\S]+?\$\$/.test(parsed.body.replace(/(^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?\n[ \t]*\2[^\n]*/g, "").replace(/(`+)[\s\S]*?\1/g, "")), [parsed.body]);
  useEffect(() => {
    if (!hasMath || math) return;
    let live = true;
    import("./math").then((plugins) => { if (live) { setMath(plugins); setMathError(false); } }).catch(() => { if (live) setMathError(true); });
    return () => { live = false; };
  }, [hasMath, math]);
  const plugins = useMemo(() => [remarkGfm, ...(hasMath && math ? [math.remarkMath] : []), [remarkObsidian, { prefix }]] as NonNullable<React.ComponentProps<typeof Markdown>["remarkPlugins"]>, [hasMath, math, prefix]);
  const open = async (target: string, wiki: boolean) => {
    const found = wiki ? resolveNote(folder, path, target, files) : {
      path: resolvePath(path.replace(/[\\/][^\\/]*$/, ""), decode(target.split("#")[0])), heading: decode(target.split("#")[1] ?? ""),
    };
    if (!found) return;
    if (pathKey(found.path) === pathKey(path) && found.heading) { jumpHeading(container.current, found.heading); return; }
    if (found.heading) {
      try {
        const source = await readText(folder, found.path);
        // Use the same parser as the preview, including Setext headings and fenced-code exclusion.
        const { unified } = await import("unified");
        const { default: remarkParse } = await import("remark-parse");
        const tree = unified().use(remarkParse).parse(frontmatter(source).body);
        const flatten = (node: { value?: string; children?: unknown[] }): string => node.value ?? node.children?.map((child) => flatten(child as typeof node)).join("") ?? "";
        const heading = tree.children.find((node) => node.type === "heading" && slug(flatten(node)) === slug(found.heading));
        if (heading?.position) jumpTo(found.path, { line: heading.position.start.line });
      } catch { /* Still open the file if its heading cannot be read. */ }
    }
    window.dispatchEvent(new CustomEvent("wmux:open-file", { detail: found.path }));
  };
  const components = useMemo<Components>(() => ({
    pre: ({ children, node }) => {
      const code = node?.children.find((child) => child.type === "element" && child.tagName === "code");
      if (code?.type !== "element") return <pre>{children}</pre>;
      const source = code.children.map((child) => child.type === "text" ? child.value : "").join("").replace(/\n$/, "");
      const classes = String(code.properties.className ?? "");
      const name = /language-([^\s,]+)/.exec(classes)?.[1] ?? "";
      if (name.toLowerCase() === "mermaid") return <Suspense fallback={<p role="status">Rendering diagram…</p>}><MermaidBlock code={source} /></Suspense>;
      return <CodeBlock code={source} name={name} />;
    },
    input: ({ node: _node, ...input }) => <input {...input} disabled={!onChange} aria-label={input.checked ? "Completed task" : "Incomplete task"}
      onChange={(event) => {
        const offset = event.currentTarget.closest("[data-task-offset]")?.getAttribute("data-task-offset");
        if (offset !== null && offset !== undefined) current.current.onChange?.(toggleTask(current.current.text, Number(offset), event.currentTarget.checked));
      }} />,
    blockquote: ({ node, children }) => {
      const type = node?.properties["data-callout"] as string | undefined;
      if (!type) return <blockquote>{children}</blockquote>;
      const fold = node?.properties["data-fold"];
      const title = String(node?.properties["data-title"] ?? type);
      const content = <div className="md-callout-content">{children}</div>;
      return fold ? <details className="md-callout" data-callout={type} open={fold === "+"}><summary>{title}</summary>{content}</details>
        : <aside className="md-callout" data-callout={type}><div className="md-callout-title">{title}</div>{content}</aside>;
    },
    a: ({ node, children, href, ...anchor }) => {
      const wiki = node?.properties["data-wiki"] as string | undefined;
      const missing = wiki !== undefined && !resolveNote(folder, path, wiki, files);
      return <a {...anchor} href={href} className={missing ? "md-missing" : undefined} aria-disabled={missing || undefined}
        title={wiki === undefined ? anchor.title : `${wiki}${missing ? " (note not found)" : ""}`}
        onClick={(event) => {
          if (wiki !== undefined) { event.preventDefault(); if (!missing) void open(wiki, true); }
          else if (href?.startsWith("#")) { event.preventDefault(); jumpHeading(container.current, href.slice(1)); }
          else if (href && !/^[a-z][a-z\d+.-]*:/i.test(href)) { event.preventDefault(); void open(href, false); }
        }}>{children}</a>;
    },
    img: ({ src, alt, title }) => <LocalImage folder={folder} path={path} target={typeof src === "string" ? src : ""} alt={alt} title={title} />,
    div: ({ node, children, ...div }) => node?.properties["data-embed"]
      ? <NoteEmbed target={String(node.properties["data-embed"])} context={current.current} /> : <div {...div}>{children}</div>,
    table: ({ node: _node, children, ...table }) => <div className="md-table-scroll"><table {...table}>{children}</table></div>,
  }), [folder, path, files, onChange, props.ancestors.join("\n")]);
  useEffect(() => {
    if (!section || !container.current) return;
    const blocks = Array.from(container.current.children).filter((node) => node instanceof HTMLElement) as HTMLElement[];
    let visible = false, level = 0, found = false;
    for (const block of blocks) {
      const heading = /^H([1-6])$/.exec(block.tagName);
      if (heading && !found && slug(block.textContent ?? "") === slug(section)) { visible = true; found = true; level = Number(heading[1]); }
      else if (visible && heading && Number(heading[1]) <= level) visible = false;
      block.hidden = !visible;
    }
    container.current.dataset.sectionMissing = found ? "false" : "true";
  }, [section, parsed.body, math]);
  return <>
    {!section && parsed.rows.length > 0 && <section className="md-properties" aria-label="Properties"><div className="md-properties-title">Properties</div><dl>{parsed.rows.map(([key, value], index) => <div key={index}><dt>{key}</dt><dd>{value || "—"}</dd></div>)}</dl></section>}
    {mathError && <p className="md-resource-status" role="status">Math could not load. Source shown below.</p>}
    <div ref={container} className="md-note-body"><Markdown remarkPlugins={plugins} rehypePlugins={hasMath && math ? [[math.rehypeKatex, { strict: "ignore", trust: false }]] : []}
      remarkRehypeOptions={{ clobberPrefix: prefix, footnoteLabel: "Footnotes" }} components={components}>{parsed.body}</Markdown></div>
    {section && <p className="md-section-missing" role="status">Heading not found: {section}</p>}
  </>;
}

export default function MarkdownPreview({ text, folder, path, onChange, outline, scrollRef }: {
  text: string; folder: string; path: string; onChange: (text: string) => void; outline: boolean; scrollRef: RefObject<HTMLDivElement | null>;
}) {
  const [files, setFiles] = useState<string[]>([]);
  const [fileError, setFileError] = useState("");
  const article = useRef<HTMLElement>(null);
  const [headings, setHeadings] = useState<{ id: string; title: string; level: number }[]>([]);
  useEffect(() => {
    let live = true;
    setFiles([]); setFileError("");
    listFiles(folder).then((files) => { if (live) setFiles(files); }).catch((error) => { if (live) setFileError(`Workspace links unavailable: ${error}`); });
    return () => { live = false; };
  }, [folder]);
  useEffect(() => {
    const update = () => setHeadings(Array.from(article.current?.querySelectorAll<HTMLElement>("[data-md-heading]") ?? [])
      .filter((node) => !node.closest(".md-embed"))
      .map((node) => ({ id: node.id, title: node.textContent ?? "", level: Number(node.tagName.slice(1)) })));
    update();
    const observer = new MutationObserver(update);
    if (article.current) observer.observe(article.current, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [text]);
  return <div className="md-reading-layout">
    <div ref={scrollRef} className="md-reading-scroll content-zoom" aria-label="Markdown preview" tabIndex={0}>
      <article ref={article} className="markdown-reading-view">
        {fileError && <p className="md-resource-status" role="status">{fileError}</p>}
        <NoteBody text={text} folder={folder} path={path} files={files} ancestors={[path]} onChange={onChange} />
      </article>
    </div>
    {outline && <nav className="md-outline" aria-label="Outline"><div className="md-outline-title">Outline</div>
      {headings.length ? <ol>{headings.map((heading) => <li key={heading.id} data-level={heading.level}><button type="button" onClick={() => jumpHeading(article.current, heading.id)}>{heading.title}</button></li>)}</ol> : <p>No headings</p>}
    </nav>}
  </div>;
}
