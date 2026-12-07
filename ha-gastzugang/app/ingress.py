"""Ingress detection helpers.

Only trust X-Ingress-Path when SUPERVISOR_TOKEN exists (add-on mode).
This prevents header spoofing in standalone Docker deployments.
"""
import os

from fastapi import Request

_SUPERVISOR_TOKEN: str | None = os.environ.get("SUPERVISOR_TOKEN")


# Only the Supervisor's ingress proxy may claim to be ingress. Without this
# check anyone reaching the direct guest port could send X-Ingress-Path and
# get admin access (fix in ha-gastzugang).
SUPERVISOR_INGRESS_IP = "172.30.32.2"


def get_ingress_path(request: Request) -> str:
    if not _SUPERVISOR_TOKEN:
        return ""
    if not request.client or request.client.host != SUPERVISOR_INGRESS_IP:
        return ""
    return request.headers.get("X-Ingress-Path", "")


def is_ingress_request(request: Request) -> bool:
    return bool(get_ingress_path(request))
