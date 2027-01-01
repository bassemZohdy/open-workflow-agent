"""Catalog functions and schema documents of a shared case, by their address."""

import hashlib
import ssl

import httpx
from open_workflow_agent.config import ExternalCatalogConfig
from open_workflow_agent.external_catalog import ExternalCatalogResolver
from open_workflow_agent.protocols import HttpClient
from open_workflow_agent.workflow import compile_workflow, resolve_and_compile_workflow


class Documents(httpx.AsyncBaseTransport):
    """Answers with the documents, and passes other requests to the server of the case."""

    def __init__(self, documents, directory):
        certificate = directory / "localhost.pem"
        verify = ssl.create_default_context(cafile=certificate) if certificate.exists() else True
        self.documents, self.server = documents, httpx.AsyncHTTPTransport(verify=verify)

    async def handle_async_request(self, request):
        if request.url.host == "localhost":
            return await self.server.handle_async_request(request)
        text = self.documents.get(str(request.url))
        return httpx.Response(404 if text is None else 200, text=text or "")


async def compile_case(case, definition, services, directory):
    """Compiles with the ``functions`` of the catalog ``trusted`` and the ``schemas``."""
    if "functions" not in case and "schemas" not in case:
        return compile_workflow(definition)
    functions, schemas = case.get("functions", {}), case.get("schemas", {})
    pins = {uri: hashlib.sha256(text.encode()).hexdigest() for uri, text in schemas.items()}
    approved = ExternalCatalogConfig(
        allowed_hosts=["s.test"], allowed_endpoints=list(schemas), integrity_pins=pins
    )
    resolver = ExternalCatalogResolver(
        {"trusted": ExternalCatalogConfig(allowed_hosts=["catalog.test", "localhost"])},
        resource_policies={"schemas": approved},
        http=HttpClient(transport=Documents({**functions, **schemas}, directory)),
    )
    services.external_catalogs = resolver
    return await resolve_and_compile_workflow(
        definition,
        trusted_catalogs=resolver.policies,
        resolver=resolver,
        catalog=services.catalog,
    )
