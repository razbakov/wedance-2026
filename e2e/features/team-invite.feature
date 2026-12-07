Feature: An owner invites someone onto the team

  An owner emails a one-time invitation or adds someone who already has an
  account. The invited person joins from the link, without asking and waiting.

  Background:
    Given the test environment is safe to write

  Scenario: An owner adds an artist and a new person joins from the invite
    Given an organiser and an artist each run a page
    When I sign in as that organiser
    And I open that page's team
    And I send a team invite by email
    Then the pending invite is listed
    When I add the artist to the team
    Then the artist is on the team
    When the invited person joins from the email link
    Then they are an editor on the team
