export function generateNginx(upstreams: string[]): string {
  const servers = upstreams.map((u) => `    server ${u}:8080;`).join('\n');
  return [
    'upstream backend {',
    '    zone backend 64k;', // one turn counter for all worker processes; without it shares are uneven
    servers,
    '}',
    '',
    'server {',
    '    listen 80;',
    '    client_max_body_size 2m;',
    '    access_log off;', // one line per request would drown every other log
    '    location / {',
    '        proxy_pass http://backend;',
    '    }',
    '}',
    '',
  ].join('\n');
}
