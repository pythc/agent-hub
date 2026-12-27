import rehypeKatex from 'rehype-katex';
import type { Options } from 'react-markdown';
import 'katex/dist/katex.min.css';

export const plugins: Options['rehypePlugins'] = [
  [rehypeKatex, { trust: false, strict: 'ignore', maxExpand: 1000 }],
];
