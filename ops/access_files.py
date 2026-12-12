"""Build two private, local handoff files from the deployed project accounts."""
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile

from deploy import IP, ROOT, SSH


REPOSITORY = "https://github.com/gaiusiuliuscaligula/adam-frost-reviews"
EXTRACT = """
import json
from pathlib import Path

conf = Path("/etc/adam-frost")
env = dict(line.split("=", 1) for line in (conf / "web.env").read_text().splitlines()
           if line.startswith("WEB_") and "=" in line)
airflow = json.loads(Path("/var/lib/afflow/simple_auth_manager_passwords.json.generated").read_text())
accounts = json.loads((conf / "accounts.json").read_text())
reader = conf / "analyst.pass"
data = {key: env[key] for key in ("WEB_USER", "WEB_PASSWORD", "WEB_READER_USER", "WEB_READER_PASSWORD")}
data.update({key: airflow[key] for key in ("admin", "reviewer")})
data.update({key: accounts[key] for key in ("af_manager", "af_reviewer", "owner@example.com", "reviewer@example.com")})
if reader.is_file() and (password := reader.read_text().strip()):
    data["af_reader"] = password
print(json.dumps(data))
"""


def owner_only(path):
    """Restrict an empty, newly created file before writing any secrets."""
    if os.name == "nt":
        who = subprocess.check_output(["whoami", "/user", "/fo", "csv", "/nh"])
        sid = re.search(rb"S-1-[0-9-]+", who).group().decode("ascii")
        subprocess.run(["icacls", str(path), "/inheritance:r", "/grant:r", f"*{sid}:(F)"],
                       check=True, stdout=subprocess.DEVNULL)
    else:
        path.chmod(0o600)


def get_logins():
    raw = subprocess.check_output([*SSH, "python3 -"], input=EXTRACT.encode(), cwd=ROOT, timeout=45)
    data = json.loads(raw)
    if any(not isinstance(value, str) or not value.strip() or value.splitlines() != [value]
           for value in data.values()):
        raise ValueError("В конфигурации есть некорректные реквизиты.")
    owner = {data[k] for k in ("WEB_PASSWORD", "admin", "owner@example.com", "af_manager")}
    customer = {data[k] for k in ("WEB_READER_PASSWORD", "reviewer", "reviewer@example.com", "af_reviewer")}
    if data["WEB_USER"] == data["WEB_READER_USER"] or owner & customer:
        raise ValueError("Проверьте разделение учётных записей владельца и заказчика.")
    return data


def render(data, *, owner):
    if owner:
        title = "Владелец проекта"
        web = "WEB_"
        airflow, pgadmin, postgres = "admin", "owner@example.com", "af_manager"
        site_help = "Можно создавать и редактировать черновики ответов."
        db_role = "администратор данных проекта"
    else:
        title = "Заказчик · Только чтение"
        web = "WEB_READER_"
        airflow, pgadmin, postgres = "reviewer", "reviewer@example.com", "af_reviewer"
        site_help = "Можно смотреть динамику, скачать сводку в CSV и копировать готовые черновики."
        db_role = "только чтение"
    content = f"""Adam Frost · {title}

1. Аналитика отзывов
https://{IP}/login
Логин     {data[web + 'USER']}
Пароль    {data[web + 'PASSWORD']}
{site_help}

2. Airflow
https://{IP}:8443/auth/login
Логин     {airflow}
Пароль    {data[airflow]}
Откройте Dags → adam_frost_reviews. Граф находится в Graph.
Для просмотра логов выберите успешный запуск, затем задачу quality и вкладку Logs.

3. pgAdmin
https://{IP}:8444/
Логин     {pgadmin}
Пароль    {data[pgadmin]}
Откройте Servers → Adam Frost. Если появится запрос пароля для подключения к базе,
введите пароль PostgreSQL из пункта 4. Затем откройте Databases → adam_frost → Schemas.

4. PostgreSQL · {db_role}
Логин     {postgres}
Пароль    {data[postgres]}
База      adam_frost
Адрес 127.0.0.1 и порт 5432 уже настроены в pgAdmin на сервере.
"""
    if owner and "af_reader" in data:
        content += f"""
Дополнительная учётная запись PostgreSQL для чтения
Логин     af_reader
Пароль    {data['af_reader']}
"""
    return content + f"""
Код проекта на GitHub
{REPOSITORY}
Инструкция и примеры SQL находятся в docs/review.md и examples/checks.sql.

Храните этот файл в защищённом месте. Он содержит пароли.
"""


def save_files(data):
    directory = ROOT / ".local"
    directory.mkdir(mode=0o700, exist_ok=True)
    if directory.is_symlink() or getattr(directory, "is_junction", lambda: False)():
        raise RuntimeError("Каталог .local должен находиться внутри папки проекта.")
    files = {"owner-access.txt": render(data, owner=True),
             "customer-access.txt": render(data, owner=False)}
    with tempfile.TemporaryDirectory(dir=directory) as temporary:
        for name, content in files.items():
            target = Path(temporary) / name
            target.touch(mode=0o600, exist_ok=False)
            owner_only(target)
            target.write_text(content, encoding="utf-8-sig")
        for name in files:
            os.replace(Path(temporary) / name, directory / name)
            print(directory / name)


if __name__ == "__main__":
    save_files(get_logins())
