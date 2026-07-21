import time
from app.scheduler.service import run_scheduler

INTERVAL = 300  # 5 minutes

if __name__ == "__main__":
    print("Boarding pass scheduler starting...")
    while True:
        run_scheduler()
        print(f"Sleeping for {INTERVAL} seconds...")
        time.sleep(INTERVAL)
