<?php

namespace App\Notifications;

use App\Services\EmailConfirmation;
use Illuminate\Notifications\Messages\MailMessage;

/**
 * "Confirm your email address", sent at registration and when the user asks for it again.
 * Always mailed, whatever the user's notification preferences: it is part of signing up.
 */
class ConfirmEmail extends BaseNotification
{
    public function via($notifiable): array
    {
        return ['mail'];
    }

    public function toMail($notifiable): MailMessage
    {
        $locale = $notifiable->language;

        return (new MailMessage)
            ->subject(__('notifications.confirm_email_subject', [], $locale))
            ->greeting(__('notifications.greeting', [], $locale))
            ->line(__('notifications.confirm_email_line1', [], $locale))
            ->action(__('notifications.confirm_email_action', [], $locale), $this->arr['url'])
            ->line(__('notifications.confirm_email_line2', ['days' => EmailConfirmation::LIFETIME_DAYS], $locale))
            ->line(__('notifications.confirm_email_noaction', [], $locale));
    }

    public function toArray($notifiable): array
    {
        return [];
    }
}
