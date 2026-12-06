## ADDED Requirements
### Requirement: One-time codes
The system SHALL ask for a one-time code after the password when two-factor sign in is on.

#### Scenario: Correct code
- **WHEN** a user enters a correct code
- **THEN** they are signed in

## MODIFIED Requirements
### Requirement: Sign in
The system SHALL let a user sign in with an email address, a password and, when it is on, a one-time code.

#### Scenario: Correct password
- **WHEN** a user enters the correct password and code
- **THEN** they are signed in

#### Scenario: Wrong password
- **WHEN** a user enters a wrong password
- **THEN** they see "Wrong email or password"

## REMOVED Requirements
### Requirement: Remember me
**Reason**: Replaced by two-factor sign in.
