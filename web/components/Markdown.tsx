// web/components/Markdown.tsx — assistant 文本的 Markdown 渲染。
// 只做 GFM（表格/任务列表/删除线/自动链接），刻意不接 rehype-highlight：代码块着色会多拖一个语言包，
// 而这里的回复是产品说明而非代码审阅，等宽 + 横向滚动已经够用。要加再按需引入。
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export function Markdown({ text }: { text: string }) {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        // 不用 rehype-raw：模型输出里的内嵌 HTML 当纯文本，不给 XSS 留口子（react-markdown 默认就是安全的）
        components={{
          // 链接统一新标签打开，避免 hash 路由被 <a href> 导航走
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
          ),
          // 代码块：外层容器横向滚动，内部不换行；inline code 走 <code> 不带 pre 父级
          pre: ({ children }) => <pre className="md-pre">{children}</pre>,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
