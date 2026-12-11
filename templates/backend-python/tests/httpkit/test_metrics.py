from fastapi.testclient import TestClient

from app.httpkit.metrics import CONTENT_TYPE, Measure, count_fault, metrics, observe, render, route_of
from app.server import bare_app


def test_faults_and_histogram_in_prometheus_text() -> None:
    count_fault('weird"class')
    observe("/x/{id}", "200", 0.02)
    text = render()
    assert 'app_faults_total{class="weird\\"class"}' in text
    assert 'app_http_request_duration_seconds_bucket{route="/x/{id}",status="200",le="0.025"}' in text
    assert 'app_http_request_duration_seconds_bucket{route="/x/{id}",status="200",le="+Inf"}' in text
    assert "# TYPE app_http_request_duration_seconds histogram" in text
    assert text.endswith("\n")


def test_metrics_response_type() -> None:
    assert metrics().headers["content-type"] == CONTENT_TYPE


def test_measure_records_the_route_template_not_the_path() -> None:
    app = bare_app()

    @app.get("/invite/{token}")
    def page(token: str) -> dict[str, str]:
        return {"ok": "yes"}

    app.add_middleware(Measure)
    TestClient(app).get("/invite/very-secret-token")
    text = render()
    assert 'route="/invite/{token}",status="200"' in text
    assert "very-secret-token" not in text


def test_route_of_without_a_route() -> None:
    assert route_of({"type": "http"}) == "unmatched"
    assert route_of({"type": "http", "root_path": "/static"}) == "/static/{path}"
