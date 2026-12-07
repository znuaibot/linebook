import { useEffect, useMemo, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { FILE_BUCKET, IMAGE_BUCKET, signPaths } from "@/lib/files";
import { extractImageRefs, parseImageRef } from "@/lib/noteFormat";

/** react-markdown strips unknown URL schemes by default; let our stable refs through, keep the default safety for everything else. */
const urlTransform = (url: string): string => {
  if (url.startsWith("linebook-image://")) return url;
  return /^(https?:|mailto:|tel:|#|\/|\.)/i.test(url) ? url : "";
};

interface Props {
  /** Markdown source. Raw HTML inside it is never rendered. */
  content: string;
}

const NotePreview = ({ content }: Props) => {
  const [signed, setSigned] = useState<Map<string, string>>(new Map());
  const refs = useMemo(() => extractImageRefs(content), [content]);
  const refKey = refs.join("\n");

  // Short-lived signed URLs, refreshed when the set of references changes and every 50 minutes.
  useEffect(() => {
    if (!refs.length) {
      setSigned(new Map());
      return;
    }
    let cancelled = false;
    const run = async () => {
      const map = await signPaths(IMAGE_BUCKET, refs);
      if (!cancelled) setSigned(map);
    };
    void run();
    const timer = window.setInterval(run, 50 * 60 * 1000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refKey]);

  const components: Components = useMemo(
    () => ({
      img: ({ src, alt }) => {
        const path = typeof src === "string" ? parseImageRef(src) : null;
        const url = path ? signed.get(path) : typeof src === "string" ? src : undefined;
        if (!url) return <span className="text-xs text-muted-foreground">[图片加载中…]</span>;
        return <img src={url} alt={alt ?? ""} loading="lazy" className="max-w-full h-auto rounded" />;
      },
      a: ({ href, children }) => {
        const path = href ? parseImageRef(href) : null;
        if (path) {
          const open = async (e: React.MouseEvent) => {
            e.preventDefault();
            const map = await signPaths(FILE_BUCKET, [path], 300);
            const url = map.get(path);
            if (url) window.open(url, "_blank", "noopener,noreferrer");
          };
          return (
            <a href="#" onClick={open} className="text-primary underline">
              {children}
            </a>
          );
        }
        return (
          <a href={href} target="_blank" rel="noopener noreferrer" className="text-primary underline">
            {children}
          </a>
        );
      },
    }),
    [signed],
  );

  return (
    <div className="prose prose-sm sm:prose-base max-w-none break-words dark:prose-invert">
      <ReactMarkdown remarkPlugins={[remarkGfm]} urlTransform={urlTransform} components={components}>
        {content}
      </ReactMarkdown>
    </div>
  );
};

export default NotePreview;
