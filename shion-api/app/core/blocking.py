import asyncio


async def run_blocking(function, *args, **kwargs):
    task = asyncio.create_task(asyncio.to_thread(function, *args, **kwargs))
    try:
        return await asyncio.shield(task)
    except asyncio.CancelledError:
        result = asyncio.gather(task, return_exceptions=True)
        while not result.done():
            try:
                await asyncio.shield(result)
            except asyncio.CancelledError:
                continue
        raise
