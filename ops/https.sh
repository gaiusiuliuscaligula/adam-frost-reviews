#!/usr/bin/env bash
set -euo pipefail
ip=$1
root=/opt/adam-frost
certname=adam-frost-ip
install -d -m 755 /var/www/adam-frost-acme
site=/etc/nginx/sites-available/adam-frost
if [[ ! -s /etc/letsencrypt/live/$certname/fullchain.pem ]]; then
cat > "$site" <<EOF
server {
    listen 80;
    server_name $ip;
    location ^~ /.well-known/acme-challenge/ { root /var/www/adam-frost-acme; }
    location / { return 301 https://$ip\$request_uri; }
}
EOF
ln -sfn "$site" /etc/nginx/sites-enabled/adam-frost
nginx -t
systemctl enable --now nginx
systemctl reload nginx
"$root/cert-env/bin/certbot" certonly --non-interactive --agree-tos --register-unsafely-without-email \
  --cert-name "$certname" --keep-until-expiring --preferred-profile shortlived \
  --webroot -w /var/www/adam-frost-acme --ip-address "$ip" --deploy-hook 'systemctl reload nginx'
fi
cat > "$site" <<EOF
map \$http_cookie \$af_web_cookie {
    default "";
    "~(?:^|; *)__Host-af_session=([^;]+)" "__Host-af_session=\$1";
}
map "\$request_method:\$uri:\$http_authorization" \$af_web_login {
    default "";
    ~^POST:/login: \$binary_remote_addr;
    ~:Basic\s \$binary_remote_addr;
}
limit_req_zone \$af_web_login zone=web_auth:10m rate=15r/m;
server {
    listen 80;
    server_name $ip;
    location ^~ /.well-known/acme-challenge/ { root /var/www/adam-frost-acme; }
    location / { return 301 https://$ip\$request_uri; }
}
server {
    listen 443 ssl;
    server_name $ip;
    if (\$host != $ip) { return 421; }
    limit_req zone=web_auth burst=20 nodelay;
    limit_req_status 429;
    ssl_certificate /etc/letsencrypt/live/$certname/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/$certname/privkey.pem;
    location / {
        proxy_pass http://127.0.0.1:8784;
        proxy_set_header Host \$host;
        proxy_set_header Cookie \$af_web_cookie;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_read_timeout 180s;
    }
}
EOF
ln -sfn "$site" /etc/nginx/sites-enabled/adam-frost
nginx -t
systemctl reload nginx
cat >/etc/systemd/system/af-cert-renew.service <<EOF
[Service]
Type=oneshot
ExecStart=$root/cert-env/bin/certbot renew --quiet
EOF
cat >/etc/systemd/system/af-cert-renew.timer <<'EOF'
[Unit]
Description=Renew certificate for Adam Frost
[Timer]
OnCalendar=*-*-* 00,08,16:10:00
RandomizedDelaySec=20m
Persistent=true
[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now af-cert-renew.timer
