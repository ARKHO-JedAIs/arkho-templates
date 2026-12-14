"""pre-token: Cognito Pre Token Generation trigger, only to bootstrap developers.

A user whose email is in DEVELOPER_EMAILS, and verified, and who is not yet in the
`developer` group (the first sign-in with Microsoft or Google happens after the
deploy seed ran) is added to it, and `developer` goes into this very token's
`cognito:groups`. An unverified email never counts: a federated provider
may let a user claim any address. The email is verified when Cognito says so
(`email_verified` = "true": native users made by an admin, and Google or an
OIDC provider that sends the claim, see the attribute mapping), or when the
user comes from a provider listed in TRUSTED_EMAIL_PROVIDERS (a single-tenant
Entra directory, whose emails the organization itself manages and which sends
no `email_verified` claim). Everyone else passes unchanged: a user with no role has no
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

# Federated users are named <provider>_<id> in the pool.
TRUSTED_EMAIL_PROVIDERS = {
    name.strip() for name in os.environ.get("TRUSTED_EMAIL_PROVIDERS", "").split(",") if name.strip()
}

cognito = boto3.client("cognito-idp")


def handler(event, context):
    try:
        return _bootstrap(event)
    except Exception as error:  # noqa: BLE001 - never block a sign-in
        logger.warning(f"pre-token: skipped for {event.get('userName')}: {error}")
        return event


def _email_verified(event) -> bool:
    attributes = (event.get("request") or {}).get("userAttributes") or {}
    if str(attributes.get("email_verified")).lower() == "true":
        return True
    username = str(event.get("userName") or "")
    return any(username.startswith(f"{provider}_") for provider in TRUSTED_EMAIL_PROVIDERS)


def _bootstrap(event):
    request = event.get("request") or {}
    email = str((request.get("userAttributes") or {}).get("email") or "").strip().lower()
    if not email or email not in DEVELOPER_EMAILS:
        return event
    if not _email_verified(event):
        logger.warning(f"pre-token: {event.get('userName')} matches DEVELOPER_EMAILS but the email is not verified")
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
