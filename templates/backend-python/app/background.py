"""Jobs outside requests. An exception is logged, counted and survived: an
unhandled one in a bare task is lost silently, and the job stops for good."""

import asyncio
from collections.abc import Callable, Coroutine

from app import logs
from app.httpkit.metrics import count_fault


class Group:
    """Tracks jobs so shutdown can stop them and wait. Job bodies are plain
    functions (database work is blocking): each run goes to a worker thread."""

    def __init__(self) -> None:
        self._tasks: set[asyncio.Task[None]] = set()

    def go(self, name: str, fn: Callable[[], None]) -> None:
        """Run fn once."""
        self._start(run_safe(name, fn))

    def every(self, name: str, interval: float, fn: Callable[[], None]) -> None:
        """Run fn at once and then every interval seconds until stop(): a daily job
        with a daily deploy would otherwise never run. A job that must not run
        twice across instances wraps its body in db.exclusive."""

        async def loop() -> None:
            while True:
                await run_safe(name, fn)
                await asyncio.sleep(interval)

        self._start(loop())

    def _start(self, coro: Coroutine[object, object, None]) -> None:
        task = asyncio.get_running_loop().create_task(coro)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    def stop(self) -> None:
        for t in self._tasks:
            t.cancel()

    async def wait(self) -> None:
        await asyncio.gather(*self._tasks, return_exceptions=True)


async def run_safe(name: str, fn: Callable[[], None]) -> None:
    try:
        await asyncio.to_thread(fn)
    except asyncio.CancelledError:
        raise
    except Exception as exc:
        count_fault("job_failed")
        logs.error("background job failed", exc_info=exc, job=name, err=f"{type(exc).__name__}: {exc}")
