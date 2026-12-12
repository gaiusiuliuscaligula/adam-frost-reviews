#!/usr/bin/env bash
set -euo pipefail
ip=$1
[[ $ip =~ ^([0-9]{1,3}\.){3}[0-9]{1,3}$ ]]
site=/etc/nginx/sites-available/af-review
cat > "$site" <<'EOF'
map "$request_method:$uri" $af_login {
    default "";
    ~^POST:/auth/token $binary_remote_addr;
    ~^POST:/authenticate/login $binary_remote_addr;
    ~^POST:/login $binary_remote_addr;
}
limit_req_zone $af_login zone=af_auth:10m rate=6r/m;
EOF
for port in 8443 8444; do
  if [[ $port == 8443 ]]; then
    referrer=no-referrer
    target=8080
    cookie='_token=$cookie__token'
  else
    referrer=same-origin
    target=5050
    cookie='pga4_session=$cookie_pga4_session'
  fi
  cat >> "$site" <<EOF
server {
    listen $port ssl;
    server_name $ip;
    if (\$host != $ip) { return 421; }
    ssl_certificate /etc/letsencrypt/live/adam-frost-ip/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/adam-frost-ip/privkey.pem;
    add_header X-Content-Type-Options nosniff always;
    proxy_hide_header Referrer-Policy;
    add_header Referrer-Policy $referrer always;
    add_header X-Robots-Tag "noindex, nofollow" always;
    limit_req zone=af_auth burst=10 nodelay;
    limit_req_status 429;
    location ^~ /execution { return 404; }
    location / {
        proxy_pass http://127.0.0.1:$target;
        proxy_set_header Host $ip:$port;
        proxy_set_header Cookie "$cookie";
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-Port $port;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Forwarded-Host $ip:$port;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_read_timeout 180s;
        proxy_buffer_size 32k;
        proxy_buffers 8 32k;
    }
}
EOF
done
ln -sfn "$site" /etc/nginx/sites-enabled/af-review
nginx -t
systemctl reload nginx
