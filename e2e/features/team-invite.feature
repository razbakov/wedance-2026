Feature: An owner invites someone onto the team

  One field adds a person who already has an account, or emails an invite when
  they don't. A separate link grants editor access until the owner cancels it.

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
    When I set the artist's title
    And I copy the invitation link
    Then the invitation link is shown
    When I cancel the invitation link
    Then the invitation link is gone
    When the invited person joins from the email link
    Then they are an editor on the team
