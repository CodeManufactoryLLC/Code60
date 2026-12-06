# auth Specification

## Purpose
How people sign in to the example app.

## Requirements

### Requirement: Sign in
The system SHALL let a user sign in with an email address and a password.

#### Scenario: Correct password
- **WHEN** a user enters the correct password
- **THEN** they are signed in

#### Scenario: Wrong password
- **WHEN** a user enters a wrong password
- **THEN** they see "Wrong email or password"

### Requirement: Sign out
The system SHALL sign a user out from every page.

#### Scenario: Sign out
- **WHEN** a user chooses Sign out
- **THEN** their session ends
