/** HTML 转义是 Markdown 渲染的第一条安全边界，原始 HTML 永远不会执行。 */
export function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

/**
 * 零依赖 Markdown 渲染器，覆盖博客最常用的标题、段落、列表、引用、代码块、
 * 粗体、斜体、链接和图片。先转义再添加受控标签，避免博客正文注入脚本。
 */
export function renderMarkdown(source: string): string {
  const lines = source.replaceAll('\r\n', '\n').split('\n')
  const output: string[] = []
  let inCode = false
  let codeLanguage = ''
  let paragraph: string[] = []
  let list: 'ul' | 'ol' | undefined

  const flushParagraph = () => {
    if (!paragraph.length) return
    output.push(`<p>${paragraph.map(renderInline).join('<br>')}</p>`)
    paragraph = []
  }
  const closeList = () => {
    if (!list) return
    output.push(`</${list}>`)
    list = undefined
  }

  for (const line of lines) {
    const fence = line.match(/^```\s*([\w+-]*)\s*$/)
    if (fence) {
      flushParagraph()
      closeList()
      if (inCode) {
        output.push('</code></pre>')
        inCode = false
      } else {
        inCode = true
        codeLanguage = fence[1]
        const language = codeLanguage ? ` class="language-${escapeHtml(codeLanguage)}"` : ''
        output.push(`<pre><code${language}>`)
      }
      continue
    }
    if (inCode) {
      output.push(`${escapeHtml(line)}\n`)
      continue
    }
    if (!line.trim()) {
      flushParagraph()
      closeList()
      continue
    }
    const heading = line.match(/^(#{1,6})\s+(.+)$/)
    if (heading) {
      flushParagraph()
      closeList()
      const level = heading[1].length
      output.push(`<h${level}>${renderInline(heading[2])}</h${level}>`)
      continue
    }
    if (/^\s*(---+|___+|\*\*\*+)\s*$/.test(line)) {
      flushParagraph()
      closeList()
      output.push('<hr>')
      continue
    }
    const quote = line.match(/^>\s?(.*)$/)
    if (quote) {
      flushParagraph()
      closeList()
      output.push(`<blockquote>${renderInline(quote[1])}</blockquote>`)
      continue
    }
    const unordered = line.match(/^\s*[-+*]\s+(.+)$/)
    const ordered = line.match(/^\s*\d+[.)]\s+(.+)$/)
    if (unordered || ordered) {
      flushParagraph()
      const wanted = unordered ? 'ul' : 'ol'
      if (list !== wanted) {
        closeList()
        list = wanted
        output.push(`<${list}>`)
      }
      output.push(`<li>${renderInline((unordered ?? ordered)![1])}</li>`)
      continue
    }
    closeList()
    paragraph.push(line)
  }
  flushParagraph()
  closeList()
  if (inCode) output.push('</code></pre>')
  return output.join('\n')
}

/** 为列表页生成纯文本摘要，不把 Markdown 标记直接塞进 HTML。 */
export function excerpt(markdown: string, length = 140): string {
  const text = markdown
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)]\([^)]*\)/g, '$1')
    .replace(/[#>*_`~-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length > length ? `${text.slice(0, length)}…` : text
}

/**
 * 行内内容先提取代码、链接和图片为占位符，再转义其余文本。URL 仅允许
 * http(s)、站内绝对路径和相对路径，javascript/data 等协议会被拒绝。
 */
function renderInline(source: string): string {
  const tokens: string[] = []
  const token = (html: string) => {
    const index = tokens.push(html) - 1
    return `\u0000${index}\u0000`
  }
  let text = source
    .replace(/`([^`]+)`/g, (_, code: string) => token(`<code>${escapeHtml(code)}</code>`))
    .replace(/!\[([^\]]*)]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g,
      (_, alt: string, url: string, title: string | undefined) => {
        const safe = safeUrl(url)
        if (!safe) return escapeHtml(alt)
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : ''
        return token(`<img src="${escapeHtml(safe)}" alt="${escapeHtml(alt)}"${titleAttr} loading="lazy">`)
      })
    .replace(/\[([^\]]+)]\(([^)\s]+)(?:\s+"([^"]*)")?\)/g,
      (_, label: string, url: string, title: string | undefined) => {
        const safe = safeUrl(url)
        if (!safe) return escapeHtml(label)
        const titleAttr = title ? ` title="${escapeHtml(title)}"` : ''
        const external = /^https?:/i.test(safe) ? ' target="_blank" rel="noopener noreferrer"' : ''
        return token(`<a href="${escapeHtml(safe)}"${titleAttr}${external}>${escapeHtml(label)}</a>`)
      })
  text = escapeHtml(text)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/__([^_]+)__/g, '<strong>$1</strong>')
    .replace(/\*([^*]+)\*/g, '<em>$1</em>')
    .replace(/_([^_]+)_/g, '<em>$1</em>')
  return text.replace(/\u0000(\d+)\u0000/g, (_, index: string) => tokens[Number(index)] ?? '')
}

function safeUrl(value: string): string | undefined {
  const url = value.trim()
  if (!url || /[\u0000-\u001f\u007f]/.test(url)) return
  if (/^(https?:\/\/|\/|\.\.?\/|#)/i.test(url)) return url
  // 没有协议的普通相对地址也允许；任何显式未知协议都拒绝。
  if (!/^[a-z][a-z\d+.-]*:/i.test(url)) return url
}
