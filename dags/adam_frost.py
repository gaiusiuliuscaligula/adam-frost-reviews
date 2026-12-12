from datetime import timedelta
import subprocess

import pendulum
from airflow.sdk import DAG, task


@task(retries=1, retry_delay=timedelta(minutes=1),
      execution_timeout=timedelta(minutes=9), do_xcom_push=False)
def run_service(job: str):
    # The OS service owns its credentials. Workers have no access to the raw database.
    result = subprocess.run(["/usr/bin/sudo", "-n", "/usr/local/bin/af-job", job],
                            stdout=subprocess.PIPE, text=True, timeout=510)
    # Emit counters through the task logger even if the worker redirects child stdout.
    for line in result.stdout.splitlines():
        if line.startswith("AF_RESULT "):
            print(line, flush=True)
    result.check_returncode()


def step(name: str):
    return run_service.override(task_id=name)(name)


with DAG(
    dag_id="adam_frost_reviews", schedule="*/10 * * * *",
    start_date=pendulum.datetime(2025, 1, 1, tz="UTC"),
    catchup=False, max_active_runs=1, is_paused_upon_creation=False,
    tags=["adam-frost"],
) as reviews:
    sources = [step("reviews"), step("products"), step("tags")]
    quality = step("quality")
    sources >> step("prepare") >> step("classify") >> step("store") >> quality
    quality >> step("exports")
    quality >> step("drafts") >> step("publish")
