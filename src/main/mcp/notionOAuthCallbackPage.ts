import { app } from 'electron';
import { readFile } from 'fs/promises';
import path from 'path';

import { getLanguage, t } from '../i18n';

export async function renderNotionOAuthCallbackPage(): Promise<string> {
  const title = t('mcpNotionOAuthPageTitle');
  const closePage = t('mcpNotionOAuthPageClose');
  const returnToApp = t('mcpNotionOAuthPageReturn');
  const language = getLanguage() === 'zh' ? 'zh-CN' : 'en';
  const space = language === 'en' ? ' ' : '';

  try {
    const assets = path.join(app.getAppPath(), app.isPackaged ? 'dist' : 'public');
    const [template, brandIcon, notionIcon] = await Promise.all([
      readFile(path.join(assets, 'oauth/notion-callback.html'), 'utf8'),
      readFile(path.join(assets, 'oauth/lobsterai.webp'), 'base64'),
      readFile(path.join(assets, 'connector-icons/notion-oauth.png'), 'base64'),
    ]);
    const values: Record<string, string> = {
      title, language, closePage, returnToApp, space,
      brand: t('mcpOAuthPageBrand'),
      context: t('mcpOAuthPageContext'),
      brandIcon: `data:image/webp;base64,${brandIcon}`,
      notionIcon: `data:image/png;base64,${notionIcon}`,
    };
    return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => values[key]);
  } catch (error) {
    console.warn('[MCP] Could not load the Notion OAuth callback page:', error);
    return `<!doctype html><html lang="${language}"><meta charset="utf-8"><title>${title}</title><h1>${title}</h1><p>${closePage}${space}${returnToApp}</p></html>`;
  }
}
