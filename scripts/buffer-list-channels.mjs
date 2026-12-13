#!/usr/bin/env node
/**
 * Buffer GraphQL API: Organization ID & 接続チャンネル一覧取得ヘルパー
 * =====================================================================
 * 使い方:
 *   BUFFER_API_KEY="your_token" node scripts/buffer-list-channels.mjs
 */

const BUFFER_API_URL = process.env.BUFFER_API_URL || 'https://api.buffer.com';
const API_KEY = (process.env.BUFFER_API_KEY || '').trim();

if (!API_KEY) {
  console.error('❌ 環境変数 BUFFER_API_KEY が設定されていません。');
  console.error('例 (PowerShell): $env:BUFFER_API_KEY="..."; npm run buffer:channels');
  process.exit(1);
}

async function gql(query, variables = {}) {
  const res = await fetch(BUFFER_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${API_KEY}`
    },
    body: JSON.stringify({ query, variables })
  });
  const json = await res.json();
  if (!res.ok || json.errors) {
    throw new Error(`Buffer GraphQL error (${res.status}): ${JSON.stringify(json.errors || json)}`);
  }
  return json.data;
}

async function main() {
  const orgData = await gql(`
    query GetOrganizations {
      account {
        organizations {
          id
          name
        }
      }
    }
  `);

  const orgs = orgData?.account?.organizations || [];
  if (orgs.length === 0) {
    console.log('⚠️ Organization が見つかりませんでした。Bufferアカウント設定を確認してください。');
    return;
  }

  console.log('=== Buffer Organizations & Channels ===\n');
  for (const org of orgs) {
    console.log(`Organization: ${org.name}`);
    console.log(`  BUFFER_ORGANIZATION_ID = ${org.id}`);

    const chData = await gql(
      `
        query GetChannels($organizationId: OrganizationId!) {
          channels(input: { organizationId: $organizationId }) {
            id
            name
            service
          }
        }
      `,
      { organizationId: org.id }
    );

    const channels = chData?.channels || [];
    if (channels.length === 0) {
      console.log('  (接続済みチャンネルなし)\n');
      continue;
    }

    for (const ch of channels) {
      const hint =
        ch.service === 'twitter' || ch.service === 'x'
          ? 'BUFFER_CHANNEL_ID_X'
          : ch.service === 'instagram'
            ? 'BUFFER_CHANNEL_ID_INSTAGRAM'
            : `BUFFER_CHANNEL_ID_${String(ch.service || 'OTHER').toUpperCase()}`;
      console.log(`  - [${ch.service}] ${ch.name}`);
      console.log(`    ${hint} = ${ch.id}`);
    }
    console.log('');
  }
}

main().catch((err) => {
  console.error('❌', err.message);
  process.exit(1);
});
