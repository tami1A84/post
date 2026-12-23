// 長文記事を読むページ：GET /a/<naddr>。読む画面のカードから、Safari で開く。
import { defineHandler } from 'nitro';
import { articlePage } from '../../lib/article-page.js';

export default defineHandler(({ context }) => articlePage(context.params.naddr));
