// Minimal HTML -> Markdown for the editor's allowed content (text, br, div, p, b/strong, i/em, u, a, img, ul/ol/li, h1-h6, code, pre, blockquote)
export function htmlToMarkdown(html: string): string {
  const wrapper = document.createElement("div");
  wrapper.innerHTML = html;

  const walk = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const el = node as HTMLElement;
    const tag = el.tagName.toLowerCase();
    const inner = Array.from(el.childNodes).map(walk).join("");
    switch (tag) {
      case "br":
        return "\n";
      case "p":
      case "div":
        return inner + "\n";
      case "strong":
      case "b":
        return `**${inner}**`;
      case "em":
      case "i":
        return `*${inner}*`;
      case "u":
        return inner;
      case "code":
        return `\`${inner}\``;
      case "pre":
        return `\n\`\`\`\n${inner}\n\`\`\`\n`;
      case "blockquote":
        return inner.split("\n").map((l) => (l ? `> ${l}` : l)).join("\n") + "\n";
      case "h1":
        return `\n# ${inner}\n`;
      case "h2":
        return `\n## ${inner}\n`;
      case "h3":
        return `\n### ${inner}\n`;
      case "h4":
        return `\n#### ${inner}\n`;
      case "h5":
        return `\n##### ${inner}\n`;
      case "h6":
        return `\n###### ${inner}\n`;
      case "a": {
        const href = el.getAttribute("href") ?? "";
        return `[${inner}](${href})`;
      }
      case "img": {
        const src = el.getAttribute("src") ?? "";
        const alt = el.getAttribute("alt") ?? "";
        return `![${alt}](${src})`;
      }
      case "ul":
        return "\n" + Array.from(el.children).map((li) => `- ${walk(li).trim()}`).join("\n") + "\n";
      case "ol":
        return "\n" + Array.from(el.children).map((li, i) => `${i + 1}. ${walk(li).trim()}`).join("\n") + "\n";
      case "li":
        return inner;
      default:
        return inner;
    }
  };

  return walk(wrapper).replace(/\n{3,}/g, "\n\n").trim() + "\n";
}
