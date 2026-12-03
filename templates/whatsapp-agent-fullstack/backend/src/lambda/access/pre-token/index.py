"""pre-token: Cognito Pre Token Generation trigger, only to bootstrap developers.

A user whose email is in DEVELOPER_EMAILS and who is not yet in the
`developer` group (the first sign-in with Microsoft or Google happens after the
deploy seed ran) is added to it, and `developer` goes into this very token's
`cognito:groups`. Everyone else passes unchanged: a user with no role has no
access until an admin assigns one.

Self-contained (no layer): it runs on every sign-in and token refresh.
"""
import logging
import os

import boto3

logger = logging.getLogger()
logger.setLevel(logging.INFO)

DEVELOPER_GROUP = "developer"
DEVELOPER_EMAILS = {
    email.strip().lower() for email in os.environ.get("DEVELOPER_EMAILS", "").split(",") if email.strip()
}

cognito = boto3.client("cognito-idp")


def handler(event, context):
    try:
        return _bootstrap(event)
    except Exception as error:  # noqa: BLE001 - never block a sign-in
        logger.warning(f"pre-token: skipped for {event.get('userName')}: {error}")
        return event


def _bootstrap(event):
    request = event.get("request") or {}
    email = str((request.get("userAttributes") or {}).get("email") or "").strip().lower()
    if not email or email not in DEVELOPER_EMAILS:
        return event
    groups = list(((request.get("groupConfiguration") or {}).get("groupsToOverride")) or [])
    if DEVELOPER_GROUP in groups:
        return event
    # The token must carry the group even if persisting it fails: the next sign-in retries.
    try:
        cognito.admin_add_user_to_group(
            UserPoolId=event["userPoolId"], Username=event["userName"], GroupName=DEVELOPER_GROUP
        )
        logger.info(f"pre-token: {event['userName']} added to {DEVELOPER_GROUP}")
    except Exception as error:  # noqa: BLE001
        logger.warning(f"pre-token: could not add {event.get('userName')} to {DEVELOPER_GROUP}: {error}")
    response = event.setdefault("response", {})
    response["claimsOverrideDetails"] = {
        "groupOverrideDetails": {"groupsToOverride": groups + [DEVELOPER_GROUP]},
    }
    return event
