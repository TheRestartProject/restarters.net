<!-- specs:hash users-v1 (25 stories) -->
# Users

Users are the people who participate in the Restarters community. The platform supports four roles: Admin (full oversight), Host (manages groups and events), Restarter (attends events and logs repairs), and NetworkCoordinator (regional oversight). Users authenticate via a single sign-on system that spans Restarters, Discourse (Talk), and MediaWiki (Wiki).

## What Guests can do

Guests can view the registration page, register a new account, log in, request password recovery, and reset their password.

A newly registered account confirms its email address through a link that is emailed to it. The link works for 7 days, and the person can ask for it again up to 3 times an hour. Until the address is confirmed, the account can log in, follow groups and sign up for events, but cannot create groups or events, record or change repairs, upload or delete photos, or send invites. Registering from an emailed invite to the same address, resetting the password, or being created by an Admin also confirms the address. Accounts that existed before confirmation was introduced count as confirmed.

## What Restarters can do

Restarters manage their own profile -- updating personal information, changing their password, uploading a profile picture, setting their preferred language, and managing notification preferences and repair skills. They can view other users' profiles, view their notifications, complete onboarding, and delete their own account. They can also log out and retrieve their profile via the API.

## What Admins can do

Admins have full user management capabilities. They can view and search all users, create new accounts, edit any user's details (including role, groups, and permissions), change Repair Directory roles, and delete user accounts. Admin changes are tracked for Zapier integration.
