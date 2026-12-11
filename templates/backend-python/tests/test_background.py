import asyncio

from app.background import Group, run_safe
from app.httpkit.metrics import fault_count


def test_error_is_counted_and_survived() -> None:
    before = fault_count("job_failed")

    def boom() -> None:
        raise RuntimeError("x")

    asyncio.run(run_safe("boom", boom))
    assert fault_count("job_failed") == before + 1


def test_every_runs_at_once_keeps_running_after_errors_and_stops() -> None:
    calls: list[int] = []

    def job() -> None:
        calls.append(1)
        if len(calls) == 1:
            raise RuntimeError("first run fails")

    async def main() -> None:
        g = Group()
        g.every("job", 0.01, job)
        await asyncio.sleep(0)
        for _ in range(200):
            if len(calls) >= 3:
                break
            await asyncio.sleep(0.01)
        g.stop()
        await g.wait()

    asyncio.run(main())
    assert len(calls) >= 3


def test_go_runs_once() -> None:
    calls: list[int] = []

    async def main() -> None:
        g = Group()
        g.go("once", lambda: calls.append(1))
        await g.wait()

    asyncio.run(main())
    assert calls == [1]
