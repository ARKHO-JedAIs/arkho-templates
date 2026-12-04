import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

/**
 * The agent's text as formatted text. Markdown only: raw HTML in an answer is
 * shown as text, never interpreted, and links open in a new tab without a referrer.
 */
const components: Components = {
  p: ({ children }) => <p className='mb-2 last:mb-0'>{children}</p>,
  ul: ({ children }) => <ul className='mb-2 list-disc space-y-0.5 pl-5 last:mb-0'>{children}</ul>,
  ol: ({ children }) => (
    <ol className='mb-2 list-decimal space-y-0.5 pl-5 last:mb-0'>{children}</ol>
  ),
  h1: ({ children }) => <h3 className='mb-1.5 mt-3 text-base font-bold first:mt-0'>{children}</h3>,
  h2: ({ children }) => <h3 className='mb-1.5 mt-3 text-base font-bold first:mt-0'>{children}</h3>,
  h3: ({ children }) => <h4 className='mb-1 mt-2.5 text-sm font-bold first:mt-0'>{children}</h4>,
  strong: ({ children }) => <strong className='font-semibold'>{children}</strong>,
  a: ({ children, href }) => (
    <a
      href={href}
      target='_blank'
      rel='noreferrer noopener'
      className='font-medium text-primary underline underline-offset-2 hover:opacity-80'
    >
      {children}
    </a>
  ),
  // Inline code is a chip; a fenced block (a `code` inside `pre`) keeps the block's own look.
  code: ({ children, className }) =>
    className ? (
      <code className={className}>{children}</code>
    ) : (
      <code className='rounded bg-foreground/10 px-1 py-0.5 font-mono text-[0.85em]'>
        {children}
      </code>
    ),
  pre: ({ children }) => (
    <pre className='mb-2 overflow-x-auto rounded-lg bg-foreground/90 p-3 font-mono text-xs leading-relaxed text-background last:mb-0'>
      {children}
    </pre>
  ),
  blockquote: ({ children }) => (
    <blockquote className='my-2 border-l-2 border-border pl-3 text-foreground-secondary'>
      {children}
    </blockquote>
  ),
  hr: () => <hr className='my-3 border-border' />,
  table: ({ children }) => (
    <div className='my-2 overflow-x-auto rounded-lg border border-border'>
      <table className='min-w-full divide-y divide-border text-xs'>{children}</table>
    </div>
  ),
  th: ({ children }) => <th className='bg-muted px-3 py-2 text-left font-semibold'>{children}</th>,
  td: ({ children }) => <td className='border-t border-border px-3 py-2'>{children}</td>,
};

export const Markdown = memo(function Markdown({ children }: { children: string }) {
  return (
    <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
      {children}
    </ReactMarkdown>
  );
});
